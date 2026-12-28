import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { ManualClock } from "@/lib/clock";
import { STANDARD_PRESET } from "@/lib/config/presets";
import { accounts, articles, sources, stories } from "@/lib/db/schema";
import { runCleanup } from "@/lib/jobs/cleanup";
import { groupArticles, setStoryHidden } from "@/lib/news/stories";
import { getNewsOverview } from "@/lib/queries/sources";
import { listStories } from "@/lib/queries/stories";
import { TUNING_NEWS } from "../fixtures/stories";
import { testDb } from "./helpers";

const db = testDb();
const HOUR = 3_600_000;
const NOW = new Date("2026-12-28T09:00:00Z");
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * HOUR);

/** One event in the words of three publishers. */
const BRIDGE = [
  "Zatvoren most kod Kanjiže zbog pukotine u nosaču",
  "Pukotina na mostu preko Tise, saobraćaj kod Kanjiže obustavljen",
  "Мост код Кањиже затворен због пукотине најмање две недеље",
] as const;

async function addSource(name: string, { isFixture = false } = {}) {
  await db.insert(sources).values({
    slug: name,
    publisherName: name,
    websiteUrl: `https://www.${name}.example/`,
    accessKind: isFixture ? "fixture" : "rss",
    accessStatus: "cleared",
    category: "vesti",
    language: "sr",
    fetchPolicy: { intervalMinutes: 30, maxItemsPerFetch: 50, storeExcerptsOnly: true },
    isEnabled: !isFixture,
    isFixture,
  });
}

let added = 0;
async function add(source: string, title: string, at: Date): Promise<string> {
  added += 1;
  const [publisher] = await db.select().from(sources).where(eq(sources.slug, source));
  if (!publisher) throw new Error(`no source ${source}`);
  const [row] = await db
    .insert(articles)
    .values({
      sourceId: publisher.id,
      canonicalUrl: `https://www.${source}.example/${added}`,
      title,
      summary: "",
      language: "sr",
      publishedAt: at,
      retrievedAt: at,
      contentHash: `hash-${added}`,
      isFixture: publisher.isFixture,
    })
    .returning({ id: articles.id });
  if (!row) throw new Error("no article");
  return row.id;
}

const group = (now = NOW) => groupArticles(db, { now, maxAgeMs: 72 * HOUR });
const visible = () => listStories(db, { since: hoursAgo(72), hidden: false });
const hidden = () => listStories(db, { since: hoursAgo(72), hidden: true });
const bridge = async () =>
  (await visible()).find((story) => /most|мост/iu.test(story.lead.title));

/** Other news of the day: a word is telling only when few items use it. */
const OTHERS = TUNING_NEWS.filter((item) => item.source === "vesnik");

beforeEach(async () => {
  for (const name of ["dnevnik", "portal", "radio", "vesnik"]) await addSource(name);
  for (const { title } of OTHERS) await add("vesnik", title, hoursAgo(30));
});

describe("stories in the database", () => {
  it("one event is one story, and the first article leads it", async () => {
    await add("portal", BRIDGE[1], hoursAgo(2));
    await add("dnevnik", BRIDGE[0], hoursAgo(5));
    const { grouped, started } = await group();
    expect(grouped).toBe(OTHERS.length + 2);
    expect(started).toBe(await db.$count(stories));
    expect(await bridge()).toMatchObject({
      firstPublishedAt: hoursAgo(5),
      lead: { title: BRIDGE[0], publisher: "dnevnik" },
      others: [{ title: BRIDGE[1], publisher: "portal" }],
      publishers: 2,
      independentSources: 2,
    });
    expect(await group()).toEqual({ grouped: 0, started: 0 });
  });

  it("a later article keeps the story's age, an older one moves it back", async () => {
    await add("dnevnik", BRIDGE[0], hoursAgo(5));
    await group();
    await add("portal", BRIDGE[1], hoursAgo(1));
    expect(await group()).toEqual({ grouped: 1, started: 0 });
    expect((await bridge())?.firstPublishedAt).toEqual(hoursAgo(5));

    await add("radio", BRIDGE[2], hoursAgo(9));
    await group();
    expect(await bridge()).toMatchObject({
      firstPublishedAt: hoursAgo(9),
      lead: { publisher: "radio" },
      others: [{ publisher: "dnevnik" }, { publisher: "portal" }],
      independentSources: 3,
    });

    await db.delete(articles).where(eq(articles.title, BRIDGE[2]));
    await group();
    expect((await bridge())?.firstPublishedAt).toEqual(hoursAgo(9));
  });

  it("two readers at once do not start two stories about one event", async () => {
    await add("dnevnik", BRIDGE[0], hoursAgo(5));
    await add("portal", BRIDGE[1], hoursAgo(2));
    const [a, b] = await Promise.all([group(), group()]);
    expect(a.grouped + b.grouped).toBe(OTHERS.length + 2);
    expect(await db.$count(stories)).toBe(a.started + b.started);
    expect((await bridge())?.others).toHaveLength(1);
  });

  it("the labelled examples never become stories", async () => {
    await addSource("primer", { isFixture: true });
    const example = await add("primer", BRIDGE[0], hoursAgo(1));
    await group();
    const [row] = await db.select().from(articles).where(eq(articles.id, example));
    expect(row?.storyId).toBeNull();
    expect(await bridge()).toBeUndefined();
  });

  it("cleanup removes a story with its last article", async () => {
    await add("dnevnik", BRIDGE[0], NOW);
    await group();
    const before = await db.$count(stories);
    const { retentionDays } = STANDARD_PRESET.news;
    const clock = new ManualClock(new Date(NOW.getTime() + (retentionDays * 24 - 1) * HOUR));
    const cleanup = () => runCleanup("cleanup-news", { db, clock, config: STANDARD_PRESET });
    expect(await cleanup()).toMatchObject({ articles: OTHERS.length, stories: before - 1 });
    expect((await bridge())?.lead.title).toBe(BRIDGE[0]);
    expect(await cleanup()).toMatchObject({ articles: 0, stories: 0 });
  });
});

describe("what readers see of the stories", () => {
  const overview = () => getNewsOverview(db, STANDARD_PRESET, { now: NOW });

  it("a hidden story stays hidden with its later articles until it is brought back", async () => {
    const [account] = await db
      .insert(accounts)
      .values({ username: "admin", role: "admin" })
      .returning({ id: accounts.id });
    if (!account) throw new Error("no account");
    await add("dnevnik", BRIDGE[0], hoursAgo(5));
    await group();
    const story = await bridge();
    if (!story) throw new Error("no story");
    const hide = (hide: boolean) =>
      setStoryHidden(db, { storyId: story.id, hidden: hide, accountId: account.id, now: NOW });

    await hide(true);
    await add("portal", BRIDGE[1], hoursAgo(1));
    await group();
    expect(await bridge()).toBeUndefined();
    expect((await overview()).stories).toEqual([]);
    expect(await hidden()).toMatchObject([
      { id: story.id, hiddenAt: NOW, others: [{ publisher: "portal" }] },
    ]);
    const [row] = await db.select().from(stories).where(eq(stories.id, story.id));
    expect(row?.hiddenByAccountId).toBe(account.id);

    await hide(false);
    expect(await hidden()).toEqual([]);
    expect((await overview()).stories).toMatchObject([
      { id: story.id, hiddenAt: null, independentSources: 2 },
    ]);
  });

  it("a source that is switched off no longer leads or counts", async () => {
    await add("dnevnik", BRIDGE[0], hoursAgo(5));
    await add("portal", BRIDGE[1], hoursAgo(1));
    await group();
    await db.update(sources).set({ isEnabled: false }).where(eq(sources.slug, "dnevnik"));
    expect(await bridge()).toMatchObject({
      firstPublishedAt: hoursAgo(5),
      lead: { publisher: "portal" },
      others: [],
      publishers: 1,
      independentSources: 1,
    });
  });

  it("the panel holds a few stories, and says how many there are", async () => {
    const titles = TUNING_NEWS.filter((item) => item.source === "radio");
    for (const { title } of titles) await add("radio", title, hoursAgo(3));
    await group();
    const { stories: shown, freshStories } = await overview();
    expect(shown).toHaveLength(STANDARD_PRESET.news.maxFeaturedStories);
    expect(freshStories).toBeGreaterThan(shown.length);
  });
});
