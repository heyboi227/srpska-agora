import { asc, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { TUNING_NEWS, type InventedSource } from "@/fixtures/labelled-news";
import { ManualClock } from "@/lib/clock";
import { STANDARD_PRESET } from "@/lib/config/presets";
import { getActiveConfig, listConfigRevisions, saveConfigRevision } from "@/lib/config/service";
import {
  accounts,
  articles,
  citations,
  feedReads,
  sources,
  threads,
  threadSummaries,
  type FetchPolicy,
} from "@/lib/db/schema";
import { runCleanup } from "@/lib/jobs/cleanup";
import type { Network } from "@/lib/news/fetch";
import {
  inspectFeed,
  listDueSources,
  readDueFeeds,
  readSource,
  waitAfterFailure,
  type ReaderDeps,
} from "@/lib/news/reader";
import {
  SOURCE_REGISTRY,
  syncSourceRegistry,
  type RegisteredSource,
} from "@/lib/news/registry";
import { setFeedReading, setPermissionNote, setSourceEnabled } from "@/lib/news/switches";
import { getNewsOverview, listSources } from "@/lib/queries/sources";
import { seedDemo } from "@/lib/seed/demo";
import { rfc822, rssFeed, type FeedEntry } from "@/lib/simulation/news/rss";
import { fakeSite, type FakeSite } from "../fixtures/fake-site";
import { STATISTICS_FEED } from "../fixtures/feeds";
import { testDb } from "./helpers";

const db = testDb();
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = new Date("2026-12-28T09:00:00Z");

const POLICY: FetchPolicy = {
  intervalMinutes: 30,
  maxItemsPerFetch: 50,
  storeExcerptsOnly: true,
};

function publisher(overrides: Partial<RegisteredSource> = {}): RegisteredSource {
  return {
    slug: "vesti",
    publisherName: "Izmišljeni dnevnik",
    websiteUrl: "https://www.vesti.example/",
    feedUrl: "https://www.vesti.example/rss",
    accessKind: "rss",
    accessStatus: "cleared",
    category: "vesti",
    language: "sr",
    ownershipGroup: null,
    termsUrl: null,
    verifiedAt: "2026-12-28",
    accessNotes: "Izmišljen izdavač za testove.",
    fetchPolicy: POLICY,
    ...overrides,
  };
}

let site: FakeSite;
let clock: ManualClock;

beforeEach(() => {
  site = fakeSite();
  clock = new ManualClock(START);
});

function deps(network: Network = site.network): ReaderDeps {
  const config = structuredClone(STANDARD_PRESET);
  config.news.readFeeds = true;
  return { db, clock, config, userAgent: "FeedReader/1.0", network };
}

/** One registered publisher, switched on. */
async function enabledSource(overrides: Partial<RegisteredSource> = {}) {
  await syncSourceRegistry(db, clock.now(), [publisher(overrides)]);
  await db.update(sources).set({ isEnabled: true });
  return reload();
}

async function reload(slug = "vesti") {
  const [row] = await db.select().from(sources).where(eq(sources.slug, slug));
  if (!row) throw new Error(`no source ${slug}`);
  return row;
}

const read = async () => readSource(await reload(), deps());
const stored = () => db.select().from(articles).orderBy(asc(articles.publishedAt));
const reads = () => db.select().from(feedReads).orderBy(asc(feedReads.startedAt));

const entry = (overrides: Partial<FeedEntry> = {}): FeedEntry => ({
  title: "Otvorena nova biblioteka u Kikindi",
  link: "https://www.vesti.example/kikinda/biblioteka",
  guid: "4001",
  pubDate: rfc822(new Date(START.getTime() - 30 * MINUTE)),
  description: "Čitaonica radi do 22 sata.",
  ...overrides,
});

describe("reading a feed", () => {
  it("stores headline, link, times and a short internal excerpt", async () => {
    await enabledSource();
    site.feed(rssFeed([entry({ extra: "<dc:creator>Izmišljena agencija</dc:creator>" })]));
    expect(await read()).toEqual({
      source: "vesti",
      outcome: "read",
      added: 1,
      changed: 0,
      skipped: 0,
      rejected: 0,
      code: null,
    });
    expect(await stored()).toMatchObject([
      {
        title: "Otvorena nova biblioteka u Kikindi",
        canonicalUrl: "https://www.vesti.example/kikinda/biblioteka",
        guid: "4001",
        summary: "",
        excerpt: "Čitaonica radi do 22 sata.",
        originCredit: "Izmišljena agencija",
        publishedAt: new Date("2026-12-28T08:30:00Z"),
        retrievedAt: START,
        isFixture: false,
      },
    ]);
    expect(await reload()).toMatchObject({
      lastSuccessfulFetchAt: START,
      lastAttemptAt: START,
      nextFetchAt: new Date(START.getTime() + 30 * MINUTE),
      consecutiveFailures: 0,
      lastErrorCode: null,
      robotsAllowed: true,
      robotsCheckedAt: START,
    });
    expect(await reads()).toMatchObject([
      {
        outcome: "read",
        httpStatus: 200,
        itemsSeen: 1,
        itemsNew: 1,
        newestItemAt: new Date("2026-12-28T08:30:00Z"),
      },
    ]);
  });

  it("asks only for changes, and an unchanged feed counts as a success", async () => {
    await enabledSource();
    site.feed(rssFeed([entry()]), { etag: '"v1"' });
    await read();
    clock.advance(30 * MINUTE);
    expect(await read()).toMatchObject({ outcome: "unchanged", added: 0 });
    expect(site.requests.at(-1)?.headers["if-none-match"]).toBe('"v1"');
    expect((await reload()).lastSuccessfulFetchAt).toEqual(clock.now());
    expect((await reads()).at(-1)).toMatchObject({ outcome: "unchanged", httpStatus: 304 });
  });

  it("keeps one row when a story is read again, renamed or moved to a new link", async () => {
    await enabledSource();
    site.feed(rssFeed([entry()]));
    await read();
    clock.advance(30 * MINUTE);
    expect(await read()).toMatchObject({ added: 0, changed: 0 });

    clock.advance(30 * MINUTE);
    site.feed(
      rssFeed([
        entry({
          title: "Nova biblioteka u Kikindi primila prve čitaoce",
          link: "https://www.vesti.example/kikinda/biblioteka-prvi-citaoci",
        }),
      ]),
    );
    expect(await read()).toMatchObject({ added: 0, changed: 1 });
    expect(await stored()).toMatchObject([
      {
        title: "Nova biblioteka u Kikindi primila prve čitaoce",
        canonicalUrl: "https://www.vesti.example/kikinda/biblioteka-prvi-citaoci",
        retrievedAt: START,
        contentChangedAt: clock.now(),
      },
    ]);
  });

  it("gives every article a story, one for both publishers of the same event", async () => {
    const portal = fakeSite();
    await syncSourceRegistry(db, clock.now(), [
      publisher(),
      publisher({
        slug: "portal",
        publisherName: "Izmišljeni portal",
        websiteUrl: "https://www.portal.example/",
        feedUrl: "https://www.portal.example/rss",
      }),
    ]);
    await db.update(sources).set({ isEnabled: true });
    const feedOf = (source: InventedSource, host: string) =>
      rssFeed(
        TUNING_NEWS.filter((item) => item.source === source).map((item, index) =>
          entry({
            title: item.title,
            description: item.excerpt,
            link: `https://www.${host}/${index}`,
            guid: String(index),
          }),
        ),
      );
    site.feed(feedOf("dnevnik", "vesti.example"));
    portal.feed(feedOf("portal", "portal.example"));
    expect(await read()).toMatchObject({ outcome: "read" });
    expect(await readSource(await reload("portal"), deps(portal.network))).toMatchObject({
      outcome: "read",
    });

    const all = await stored();
    expect(all.filter((article) => article.storyId === null)).toEqual([]);
    const bridge = all.filter((article) => article.title.includes("Kanjiž"));
    expect(bridge.map((article) => article.title).sort()).toEqual([
      "Kanjiža koncertom na trgu obeležava dan opštine",
      "Pukotina na mostu preko Tise, saobraćaj kod Kanjiže obustavljen",
      "Zatvoren most kod Kanjiže zbog pukotine u nosaču",
    ]);
    expect(new Set(bridge.map((article) => article.storyId)).size).toBe(2);
  });

  it("does not let a publisher make an old story new again", async () => {
    await enabledSource();
    const published = new Date(START.getTime() - 20 * HOUR);
    site.feed(rssFeed([entry({ pubDate: rfc822(published) })]));
    await read();

    clock.advance(HOUR);
    site.feed(rssFeed([entry({ pubDate: rfc822(clock.now()) })]));
    await read();
    expect(await stored()).toMatchObject([
      { publishedAt: published, updatedAtSource: clock.now(), contentChangedAt: null },
    ]);

    // The same words under a new id and a new link are still the same story.
    clock.advance(HOUR);
    site.feed(
      rssFeed([entry({ guid: "9", link: "/opet/biblioteka", pubDate: rfc822(clock.now()) })]),
    );
    expect(await read()).toMatchObject({ added: 0, skipped: 1 });
    expect((await reads()).at(-1)?.reasons).toEqual({ duplicate: 1 });
    expect(await stored()).toHaveLength(1);
  });

  it("moves a publication time back when the publisher corrects it", async () => {
    await enabledSource();
    site.feed(rssFeed([entry()]));
    await read();
    const earlier = new Date(START.getTime() - 5 * HOUR);
    site.feed(rssFeed([entry({ pubDate: rfc822(earlier) })]));
    await read();
    expect(await stored()).toMatchObject([{ publishedAt: earlier, updatedAtSource: null }]);
  });

  it("skips stories that were already old when first seen", async () => {
    await enabledSource();
    site.feed(
      rssFeed([
        entry(),
        entry({
          title: "Prošlogodišnji sneg na Tari",
          guid: "1",
          link: "/sneg",
          pubDate: rfc822(new Date(START.getTime() - 73 * HOUR)),
        }),
      ]),
    );
    expect(await read()).toMatchObject({ outcome: "read", added: 1, skipped: 1 });
    expect((await reads())[0]?.reasons).toEqual({ too_old: 1 });
  });

  it("stores day-only dates as days, and asks again for a story dated tomorrow", async () => {
    await enabledSource({ fetchPolicy: { ...POLICY, dateSource: "link" } });
    site.feed(STATISTICS_FEED.replace("20261227", "20261229"), { etag: '"s1"' });
    expect(await read()).toMatchObject({ added: 1, rejected: 1 });
    expect(await stored()).toMatchObject([
      { publishedAt: new Date("2026-12-27T23:00:00Z"), publishedDateOnly: true },
    ]);
    expect((await reload()).feedEtag).toBeNull();
    clock.advance(24 * HOUR);
    expect(await read()).toMatchObject({ outcome: "read", added: 1, rejected: 0 });
    expect((await reload()).feedEtag).toBe('"s1"');
  });

  it("leaves a link alone that another registered feed of the same site brought", async () => {
    await syncSourceRegistry(db, clock.now(), [
      publisher(),
      publisher({ slug: "vesti-sport", feedUrl: "https://www.vesti.example/rss" }),
    ]);
    site.feed(rssFeed([entry()]));
    await readSource(await reload("vesti"), deps());
    expect(await readSource(await reload("vesti-sport"), deps())).toMatchObject({
      added: 0,
      skipped: 1,
    });
    expect(await stored()).toHaveLength(1);
  });
});

describe("failures", () => {
  it("records each failure, waits longer every time, and recovers", async () => {
    await enabledSource();
    site.feed(rssFeed([entry()]));
    await read();
    const lastGood = clock.now();

    site.answer("/rss", { status: 503 });
    const waits: number[] = [];
    for (let attempt = 1; attempt <= 6; attempt += 1) {
      clock.advance(HOUR);
      expect(await read()).toMatchObject({ outcome: "failed", code: "http_503" });
      const row = await reload();
      expect(row.consecutiveFailures).toBe(attempt);
      expect(row.lastSuccessfulFetchAt).toEqual(lastGood);
      waits.push(((row.nextFetchAt?.getTime() ?? 0) - clock.now().getTime()) / MINUTE);
    }
    expect(waits).toEqual([30, 60, 120, 240, 360, 360]);
    expect(await reload()).toMatchObject({ lastErrorCode: "http_503" });
    expect((await reads()).at(-1)).toMatchObject({
      outcome: "failed",
      httpStatus: 503,
      errorCode: "http_503",
    });
    expect(await stored()).toHaveLength(1);

    clock.advance(HOUR);
    site.feed(
      rssFeed([entry({ guid: "2", link: "/druga", title: "Vašar u Šapcu počinje u petak" })]),
    );
    expect(await read()).toMatchObject({ outcome: "read", added: 1 });
    expect(await reload()).toMatchObject({
      consecutiveFailures: 0,
      lastErrorCode: null,
      lastError: null,
    });
  });

  it("stays away as long as the publisher asks", async () => {
    await enabledSource();
    site.answer("/rss", { status: 429, headers: { "retry-after": "36000" } });
    await read();
    expect((await reload()).nextFetchAt).toEqual(new Date(START.getTime() + 10 * HOUR));
  });

  it("comes back within an hour when no server answered, because that may be our own fault", async () => {
    await enabledSource();
    const offline: Network = {
      ...site.network,
      lookup: (_host, _options, callback) =>
        callback(Object.assign(new Error("no network"), { code: "EAI_AGAIN" }), []),
    };
    const waitAfter = async (network: Network) => {
      const { nextFetchAt } = await reload();
      if (nextFetchAt) clock.set(nextFetchAt);
      await readSource(await reload(), deps(network));
      const row = await reload();
      const wait = ((row.nextFetchAt?.getTime() ?? 0) - clock.now().getTime()) / MINUTE;
      return [row.lastErrorCode, wait];
    };
    const waits = [];
    for (let attempt = 1; attempt <= 5; attempt += 1) waits.push(await waitAfter(offline));
    expect(waits).toEqual([30, 60, 60, 60, 60].map((wait) => ["dns", wait]));
    // A server in trouble is spared again, step by step.
    site.answer("/rss", { status: 500 });
    site.answer("/robots.txt", { status: 404 });
    expect(await waitAfter(site.network)).toEqual(["http_500", 120]);
    expect(await waitAfter(site.network)).toEqual(["http_500", 240]);
  });

  it("never asks a slow feed sooner than usual", () => {
    const rare = { intervalMs: 2 * HOUR, previousMs: null };
    expect(waitAfterFailure({ code: "dns", retryAfterMs: undefined }, rare)).toBe(2 * HOUR);
  });

  it.each([
    ["not_a_feed", "<!DOCTYPE html><html><body>Održavanje</body></html>"],
    ["empty_feed", rssFeed([])],
    ["no_usable_items", rssFeed([entry({ pubDate: "nekad" })])],
    [
      "bad_encoding",
      rssFeed([
        entry({ title: "Óãàøåí ïîæàð ó ñêëàäèøòó" }),
        entry({ title: "Îòâîðåí ìîñò êîä Êàœèæå", link: "/b", guid: "b" }),
        entry({ pubDate: "nekad", link: "/c", guid: "c" }),
      ]),
    ],
  ])("reports %s and stores nothing", async (code, body) => {
    await enabledSource();
    site.feed(body, { etag: '"bad"' });
    expect(await read()).toMatchObject({ outcome: "failed", code });
    expect(await stored()).toHaveLength(0);
    // A failed read must not teach the reader that this version is known.
    expect((await reload()).feedEtag).toBeNull();
  });

  it("takes a feed that holds no news at the moment as a good read", async () => {
    await enabledSource({ fetchPolicy: { ...POLICY, leaveOut: { titles: ["Kviz"] } } });
    site.feed(rssFeed([entry({ title: "Kviz: Reke Srbije" })]), { etag: '"v1"' });
    expect(await read()).toMatchObject({ outcome: "read", added: 0, skipped: 1, code: null });
    expect(await reload()).toMatchObject({ consecutiveFailures: 0, feedEtag: '"v1"' });
    expect((await reads())[0]?.reasons).toEqual({ not_news: 1 });
  });

  it("obeys robots.txt, asks for it once a day, and stays away for a day when refused", async () => {
    await enabledSource();
    site.answer("/robots.txt", { status: 200, body: "User-agent: *\nDisallow: /rss\n" });
    site.feed(rssFeed([entry()]));
    expect(await read()).toMatchObject({ outcome: "failed", code: "robots_disallowed" });
    expect(site.count("/rss")).toBe(0);
    expect((await reload()).nextFetchAt).toEqual(new Date(START.getTime() + 24 * HOUR));

    site.answer("/robots.txt", { status: 404 });
    clock.advance(24 * HOUR);
    site.feed(rssFeed([entry({ pubDate: rfc822(clock.now()) })]));
    expect(await read()).toMatchObject({ outcome: "read" });
    clock.advance(12 * HOUR);
    await read();
    expect(site.count("/robots.txt")).toBe(2);
    expect(site.count("/rss")).toBe(2);
  });

  it("needs an answer about robots.txt once, then tolerates a gap", async () => {
    await enabledSource();
    site.answer("/robots.txt", { status: 500 });
    site.feed(rssFeed([entry()]));
    expect(await read()).toMatchObject({ outcome: "failed", code: "robots_unreachable" });
    expect(site.count("/rss")).toBe(0);

    site.answer("/robots.txt", { status: 404 });
    expect(await read()).toMatchObject({ outcome: "read" });
    site.answer("/robots.txt", { status: 500 });
    clock.advance(25 * HOUR);
    expect(await read()).toMatchObject({ outcome: "read" });
    clock.advance(31 * 24 * HOUR);
    expect(await read()).toMatchObject({ outcome: "failed", code: "robots_unreachable" });
  });
});

describe("which feeds are read", () => {
  it("does nothing while the switch is off, which is the default", async () => {
    await enabledSource();
    expect(STANDARD_PRESET.news.readFeeds).toBe(false);
    const off = deps();
    off.config.news.readFeeds = false;
    expect(await readDueFeeds(off)).toEqual([]);
    expect(site.requests).toHaveLength(0);
  });

  it("reads every source in its own rhythm", async () => {
    await syncSourceRegistry(db, clock.now(), [
      publisher({ slug: "a" }),
      publisher({ slug: "b", fetchPolicy: { ...POLICY, intervalMinutes: 60 } }),
      publisher({ slug: "c" }),
    ]);
    await db.update(sources).set({ isEnabled: true });
    await db.update(sources).set({ isEnabled: false }).where(eq(sources.slug, "c"));
    site.feed(rssFeed([entry()]));
    const round = async () => (await readDueFeeds(deps())).map((report) => report.source);

    expect(await round()).toEqual(["a", "b"]);
    clock.advance(5 * MINUTE);
    expect(await round()).toEqual([]);
    // The job runs every five minutes; a source due within a minute is read now.
    clock.advance(24.5 * MINUTE);
    expect(await round()).toEqual(["a"]);
    clock.advance(28 * MINUTE);
    expect(await round()).toEqual([]);
    clock.advance(2.5 * MINUTE);
    expect(await round()).toEqual(["a", "b"]);
  });

  it("never reads a source without the needed permission", async () => {
    const source = await enabledSource({ accessStatus: "permission_needed" });
    expect(await listDueSources(db, clock.now())).toEqual([]);
    await setPermissionNote(db, {
      sourceId: source.id,
      note: "Saglasnost redakcije, poruka od 5. januara 2027.",
      now: clock.now(),
    });
    expect(await listDueSources(db, clock.now())).toHaveLength(1);
  });
});

describe("the reviewed list of publishers", () => {
  it("adds every publisher switched off", async () => {
    const result = await syncSourceRegistry(db, clock.now());
    expect(result).toEqual({ added: SOURCE_REGISTRY.length, updated: 0, switchedOff: 0 });
    const rows = await db.select().from(sources);
    expect(rows.every((row) => !row.isEnabled && !row.isFixture)).toBe(true);
    expect(await syncSourceRegistry(db, clock.now())).toEqual({
      added: 0,
      updated: 0,
      switchedOff: 0,
    });
  });

  it("updates the facts, keeps the administrator's choices, and restarts a moved feed", async () => {
    await enabledSource();
    site.feed(rssFeed([entry()]), { etag: '"v1"' });
    await read();
    const renamed = publisher({ publisherName: "Novi dnevnik" });
    expect(await syncSourceRegistry(db, clock.now(), [renamed])).toMatchObject({ updated: 1 });
    expect(await reload()).toMatchObject({
      publisherName: "Novi dnevnik",
      isEnabled: true,
      feedEtag: '"v1"',
    });
    await syncSourceRegistry(db, clock.now(), [
      publisher({ feedUrl: "https://www.vesti.example/nova-adresa" }),
    ]);
    expect(await reload()).toMatchObject({
      isEnabled: true,
      feedEtag: null,
      nextFetchAt: null,
      robotsCheckedAt: null,
    });
  });

  it("switches off what may no longer be read or is no longer listed", async () => {
    await enabledSource();
    expect(
      await syncSourceRegistry(db, clock.now(), [publisher({ accessStatus: "unavailable" })]),
    ).toEqual({ added: 0, updated: 1, switchedOff: 1 });
    expect((await reload()).isEnabled).toBe(false);

    await syncSourceRegistry(db, clock.now(), [publisher()]);
    await db.update(sources).set({ isEnabled: true });
    expect(await syncSourceRegistry(db, clock.now(), [publisher({ slug: "drugi" })])).toEqual({
      added: 1,
      updated: 0,
      switchedOff: 1,
    });
    expect((await reload()).isEnabled).toBe(false);
  });

  it("lists only https feeds on the publisher's own site, each with its notes", () => {
    for (const source of SOURCE_REGISTRY) {
      expect(source.accessNotes.length).toBeGreaterThan(40);
      if (!source.feedUrl) {
        expect(source.accessStatus).toBe("unavailable");
        continue;
      }
      const feed = new URL(source.feedUrl);
      expect(feed.protocol).toBe("https:");
      expect(feed.hostname).toBe(new URL(source.websiteUrl).hostname);
    }
  });
});

describe("the administrator's switches", () => {
  async function admin(): Promise<string> {
    const [row] = await db
      .insert(accounts)
      .values({ username: "admin", role: "admin" })
      .returning({ id: accounts.id });
    if (!row) throw new Error("no account");
    return row.id;
  }

  it("records the master switch as a configuration revision", async () => {
    const accountId = await admin();
    await saveConfigRevision(db, {
      config: structuredClone(STANDARD_PRESET),
      changeKind: "seed",
      changedByAccountId: null,
      reason: "početak",
    });
    await setFeedReading(db, { enabled: true, accountId });
    await setFeedReading(db, { enabled: true, accountId });
    expect((await getActiveConfig(db)).news.readFeeds).toBe(true);
    expect((await listConfigRevisions(db)).map((revision) => revision.reason)).toEqual([
      "Čitanje vesti: uključeno.",
      "početak",
    ]);
  });

  it("switches a source on only when it may be read", async () => {
    await syncSourceRegistry(db, clock.now(), [
      publisher({ accessStatus: "permission_needed" }),
    ]);
    const source = await reload();
    const on = () =>
      setSourceEnabled(db, { sourceId: source.id, enabled: true, now: clock.now() });
    expect(await on()).toEqual({ ok: false, reason: "permission_needed" });
    const note = "Saglasnost redakcije, poruka od 5. januara 2027.";
    await setPermissionNote(db, { sourceId: source.id, note, now: clock.now() });
    expect(await on()).toEqual({ ok: true });
    expect(await reload()).toMatchObject({ isEnabled: true, permissionNote: note });

    await setPermissionNote(db, { sourceId: source.id, note: "  ", now: clock.now() });
    expect(await reload()).toMatchObject({ isEnabled: false, permissionNote: "" });
    expect(
      await setSourceEnabled(db, {
        sourceId: "00000000-0000-0000-0000-000000000000",
        enabled: true,
        now: clock.now(),
      }),
    ).toEqual({ ok: false, reason: "not_found" });
  });
});

describe("the administrator's test read", () => {
  it("shows what would be read and stores nothing", async () => {
    await enabledSource();
    site.feed(rssFeed([entry(), entry({ guid: "2", link: "/b", pubDate: "nekad" })]));
    const before = await reload();
    const result = await inspectFeed(before, {
      now: clock.now(),
      userAgent: "FeedReader/1.0",
      network: site.network,
    });
    expect(result).toMatchObject({
      ok: true,
      format: "rss",
      seen: 2,
      usable: 1,
      reasons: { no_date: 1 },
      samples: [{ title: "Otvorena nova biblioteka u Kikindi", dateOnly: false }],
    });
    expect(await stored()).toHaveLength(0);
    expect(await reads()).toHaveLength(0);
    expect(await reload()).toEqual(before);
  });

  it("names the problem", async () => {
    const source = await enabledSource();
    const inspect = () =>
      inspectFeed(source, {
        now: clock.now(),
        userAgent: "FeedReader/1.0",
        network: site.network,
      });
    site.answer("/rss", { status: 404 });
    expect(await inspect()).toMatchObject({ ok: false, code: "http_404" });
    site.answer("/robots.txt", { status: 200, body: "User-agent: *\nDisallow: /" });
    expect(await inspect()).toMatchObject({ ok: false, code: "robots_disallowed" });
  });
});

describe("what readers see", () => {
  const overview = async () => getNewsOverview(db, deps().config, { now: clock.now() });

  it("shows the labelled examples only until a real source is on", async () => {
    await seedDemo(db, { now: START, createAdmin: false, log: () => {} });
    const demo = await overview();
    expect(demo.state).toBe("demo");
    expect(demo.stories).toEqual([]);
    const labelled = (await stored()).filter((article) => article.isFixture);
    const ids = labelled.map((article) => article.id);
    expect(demo.examples).toHaveLength(STANDARD_PRESET.news.maxFeaturedStories);
    for (const example of demo.examples) expect(ids).toContain(example.id);

    await db.update(sources).set({ isEnabled: true }).where(eq(sources.slug, "021"));
    expect(await overview()).toMatchObject({ state: "waiting", stories: [], examples: [] });
  });

  it("shows only fresh stories, newest first, and hides a source that is switched off", async () => {
    const source = await enabledSource();
    const at = (hoursAgo: number) => rfc822(new Date(START.getTime() - hoursAgo * HOUR));
    site.feed(
      rssFeed([
        entry({ guid: "1", link: "/a", title: "Vest od juče uveče iz Niša", pubDate: at(23) }),
        entry({ guid: "2", link: "/b", title: "Vest od prekjuče iz Niša", pubDate: at(25) }),
        entry({ guid: "3", link: "/c", title: "Jutrošnja vest iz Niša", pubDate: at(2) }),
      ]),
    );
    await read();
    const fresh = await overview();
    expect(fresh.state).toBe("fresh");
    expect(fresh.stories.map((story) => story.lead.title)).toEqual([
      "Jutrošnja vest iz Niša",
      "Vest od juče uveče iz Niša",
    ]);

    // Time passes and nothing is read: stories age out and the panel says why.
    clock.advance(23 * HOUR);
    expect(await overview()).toMatchObject({ state: "stale", stories: [] });

    clock.set(START);
    await setSourceEnabled(db, { sourceId: source.id, enabled: false, now: START });
    expect((await overview()).stories).toEqual([]);
  });

  it("counts the articles of every publisher separately", async () => {
    await seedDemo(db, { now: START, createAdmin: false, log: () => {} });
    const examples = (await stored()).length;
    await enabledSource();
    site.feed(rssFeed([entry()]));
    await read();
    const counts = (await listSources(db)).map((row) => [row.publisherName, row.articleCount]);
    expect(counts.filter(([, count]) => count !== 0)).toEqual([
      ["Izmišljeni dnevnik", 1],
      ["Demo izvor (fikstura)", examples],
    ]);
  });

  it("never shows a publisher's text", async () => {
    await enabledSource();
    site.feed(rssFeed([entry({ description: "OVAJ TEKST JE SAMO ZA INTERNU UPOTREBU" })]));
    await read();
    expect((await stored())[0]?.excerpt).toBe("OVAJ TEKST JE SAMO ZA INTERNU UPOTREBU");
    const shown = await overview();
    expect(shown.stories).toHaveLength(1);
    expect(JSON.stringify(shown)).not.toContain("INTERNU");
  });
});

describe("cleanup of old news", () => {
  it("removes old articles and reads, but nothing recent", async () => {
    await enabledSource();
    site.feed(rssFeed([entry()]));
    await read();
    clock.advance(20 * 24 * HOUR);
    site.feed(
      rssFeed([
        entry({
          guid: "2",
          link: "/druga",
          title: "Druga vest iz Bora",
          pubDate: rfc822(clock.now()),
        }),
      ]),
    );
    await read();
    clock.advance(11 * 24 * HOUR);
    const result = await runCleanup("cleanup-news", { db, clock, config: deps().config });
    expect(result).toEqual({ articles: 1, stories: 1, feedReads: 1 });
    expect(await stored()).toMatchObject([{ title: "Druga vest iz Bora" }]);
    expect(await reads()).toHaveLength(1);
  });

  it("keeps every article the forum relies on", async () => {
    await seedDemo(db, { now: START, createAdmin: false, log: () => {} });
    const examples = (await stored()).length;
    await enabledSource();
    site.feed(
      rssFeed([
        entry({ guid: "1", link: "/a", title: "Vest koju neko navodi" }),
        entry({ guid: "2", link: "/b", title: "Vest iz sažetka rasprave" }),
        entry({ guid: "3", link: "/c", title: "Vest koju niko ne navodi" }),
      ]),
    );
    await read();
    const idOf = async (title: string) => {
      const row = (await stored()).find((article) => article.title === title);
      if (!row) throw new Error(`no article ${title}`);
      return row.id;
    };
    const [thread] = await db.select({ id: threads.id }).from(threads).limit(1);
    if (!thread) throw new Error("the seed has no thread");
    await db.insert(citations).values({
      targetType: "thread",
      targetId: thread.id,
      articleId: await idOf("Vest koju neko navodi"),
      claimExcerpt: "Tvrdnja iz teme.",
    });
    await db.insert(threadSummaries).values({
      threadId: thread.id,
      revision: 99,
      body: "Sažetak za test.",
      script: "Latin",
      coversCommentCount: 0,
      sourceArticleIds: [await idOf("Vest iz sažetka rasprave")],
    });
    clock.advance(40 * 24 * HOUR);
    const result = await runCleanup("cleanup-news", { db, clock, config: deps().config });
    expect(result).toMatchObject({ articles: 1 });
    const left = await stored();
    expect(left).toHaveLength(examples + 2);
    expect(left.map((article) => article.title)).not.toContain("Vest koju niko ne navodi");
  });
});
