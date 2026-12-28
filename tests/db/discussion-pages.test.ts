import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { accounts, articles, stories, threads } from "@/lib/db/schema";
import type { Actor } from "@/lib/domain/actors";
import { addComment } from "@/lib/domain/comments";
import { lockStoryForThread } from "@/lib/domain/discussions";
import { isDomainError } from "@/lib/domain/errors";
import {
  latestModerationDecision,
  moderateContent,
  moderateStory,
} from "@/lib/domain/moderation";
import { createThread } from "@/lib/domain/threads";
import { runCleanup } from "@/lib/jobs/cleanup";
import type { QuotedCitation } from "@/lib/providers/types";
import { listHiddenContent, listQuarantinedActions } from "@/lib/queries/admin";
import { loadCommentTree } from "@/lib/queries/comments";
import { getStory, hasSensitiveThread, listStories } from "@/lib/queries/stories";
import { getThreadDetail, listThreads } from "@/lib/queries/threads";
import { testDb } from "./helpers";
import { jobHarness, type JobHarness } from "./jobs-fixture";
import {
  addArticle,
  addNote,
  addStory,
  changeArticle,
  newsConfig,
  switchSource,
} from "./news-fixture";

/** What readers and the administrator see of a discussion, and how it ends with its story. */

const db = testDb();
const HOUR = 3_600_000;

let h: JobHarness;
let admin: Actor;
let storyId: string;
let first: string;
let second: string;

const hoursAgo = (hours: number) => new Date(h.clock.now().getTime() - hours * HOUR);
const services = () => h.deps().buildContext(h.config);

const CLOSED = "Zbog pukotine je zatvoren most kod Kanjiže, a popravka će trajati 14 dana.";
const DETOUR = "Direktorka puteva Mara Vidojev kaže da se Tisa do tada prelazi kod Sente.";

beforeEach(async () => {
  h = await jobHarness(db, { config: newsConfig() });
  const [account] = await db
    .insert(accounts)
    .values({ username: "admin", role: "admin" })
    .returning({ id: accounts.id });
  if (!account) throw new Error("no account");
  admin = { kind: "admin", accountId: account.id };
  const story = await addStory(db, [
    {
      source: "dnevnik",
      title: "Zatvoren most kod Kanjiže",
      excerpt: "Most na Tisi zatvoren je zbog pukotine u nosaču. Popravka traje 14 dana.",
      at: hoursAgo(3),
    },
    {
      source: "portal",
      title: "Preko Tise kod Sente",
      excerpt: "Direktorka puteva Mara Vidojev uputila je vozače na prelaz kod Sente.",
      at: hoursAgo(2),
    },
  ]);
  storyId = story.storyId;
  [first = "", second = ""] = story.articleIds;
  await addNote(db, {
    storyId,
    communityId: h.communityId,
    points: [
      { text: CLOSED, articleIds: [first] },
      { text: DETOUR, articleIds: [second] },
    ],
    createdAt: hoursAgo(1),
  });
});

async function openThread(
  body = `${CLOSED} Kuda vi idete dok most ne proradi?`,
  citations: QuotedCitation[] = [{ source: first, sentence: CLOSED }],
): Promise<string> {
  const thread = await createThread(
    {
      actor: h.people.personaA,
      actionKey: "test:most",
      communitySlug: h.people.communitySlug,
      title: "Most kod Kanjiže: kuda sada?",
      body,
      tags: ["putevi"],
      citations,
      storyId,
    },
    services(),
  );
  if (thread.status !== "published") throw new Error(`No thread: ${thread.codes.join()}`);
  return thread.id;
}

async function reply(threadId: string, body: string, citations: QuotedCitation[]) {
  const actor = h.people.personaB;
  const comment = await addComment(
    { actor, actionKey: `test:${body.length}`, threadId, body, citations },
    services(),
  );
  if (comment.status !== "published") throw new Error(`No reply: ${comment.codes.join()}`);
  return comment.id;
}

/** The code a service refuses with. */
async function refusal(act: Promise<unknown>): Promise<unknown> {
  try {
    await act;
  } catch (error) {
    if (isDomainError(error)) return error.details.code ?? error.code;
    throw error;
  }
  return "not refused";
}

const statusOf = async (threadId: string) => (await getThreadDetail(db, threadId))?.status;

describe("hiding a story", () => {
  const WHY = "Dva teksta u ovoj vesti govore o različitim mostovima.";
  const hide = (explanation = "") =>
    moderateStory({ actor: admin, storyId, action: "hide", explanation }, services());
  const restoreStory = () =>
    moderateStory({ actor: admin, storyId, action: "restore", explanation: "" }, services());
  const restoreThread = (targetId: string) =>
    moderateContent(
      {
        actor: admin,
        targetType: "thread",
        targetId,
        action: "restore",
        explanation: "Tekstovi su ipak o istom mostu.",
      },
      services(),
    );
  const isHidden = async () => (await getStory(db, storyId))?.hiddenAt !== null;

  it("one that nobody discusses goes without a word", async () => {
    expect(await hide()).toBeNull();
    expect(await isHidden()).toBe(true);
    expect(h.val.calls).toBe(0);
    await restoreStory();
    expect(await isHidden()).toBe(false);
  });

  it("a discussed one takes its thread with it, and readers are told why", async () => {
    const threadId = await openThread();
    expect(await refusal(hide())).toBe("explanation_needed");
    expect(await refusal(hide("Pogrešno"))).toBe("explanation_needed");
    expect(await refusal(hide("Two different bridges were taken for one."))).toBe(
      "gate_quarantined",
    );
    expect([await isHidden(), await statusOf(threadId)]).toEqual([false, "published"]);

    expect(await hide(WHY)).toBe(threadId);
    expect([await isHidden(), await statusOf(threadId)]).toEqual([true, "hidden"]);
    expect(await latestModerationDecision(db, "thread", threadId)).toMatchObject({
      action: "hide",
      explanation: WHY,
      actorAccountId: admin.kind === "admin" && admin.accountId,
    });
    const listed = (hidden: boolean) => listStories(db, { since: hoursAgo(72), hidden });
    expect(await listed(false)).toEqual([]);
    expect(await listed(true)).toMatchObject([
      { id: storyId, thread: { id: threadId, status: "hidden" } },
    ]);
  });

  it("only the administrator can still read a hidden thread", async () => {
    const body = `${CLOSED} Kuda vi idete dok most ne proradi? Meni je to put do posla, pa me zanima da li neko zna koliko se čeka kod Sente i da li skela radi.`;
    const threadId = await openThread(body);
    await hide(WHY);
    expect(await getThreadDetail(db, threadId)).toMatchObject({
      title: "",
      excerpt: "",
      body: "",
      tags: [],
      sources: [],
    });
    expect(await listHiddenContent(db)).toMatchObject([{ id: threadId, body }]);
  });

  it("the thread comes back by itself, and not before the story", async () => {
    const threadId = await openThread();
    await hide(WHY);
    h.val.calls = 0;
    expect(await refusal(restoreThread(threadId))).toBe("story_hidden");
    expect(h.val.calls).toBe(0);

    await restoreStory();
    expect([await isHidden(), await statusOf(threadId)]).toEqual([false, "hidden"]);
    await restoreThread(threadId);
    expect(await statusOf(threadId)).toBe("published");
  });

  it("the thread stays hidden when the story is hidden again while it is checked", async () => {
    const threadId = await openThread();
    await hide(WHY);
    await restoreStory();
    h.val.meanwhile = () => hide();
    expect(await refusal(restoreThread(threadId))).toBe("story_hidden");
    expect(await statusOf(threadId)).toBe("hidden");
  });

  it("a thread that is published at the last moment is not left behind", async () => {
    let hiding: Promise<unknown> | undefined;
    await db.transaction(async (tx) => {
      await lockStoryForThread(tx, storyId);
      hiding = refusal(hide());
      await new Promise((resolve) => setTimeout(resolve, 150));
      await tx.update(threads).set({ storyId }).where(eq(threads.id, h.threadId));
    });
    expect(await hiding).toBe("story_has_thread");
    expect(await isHidden()).toBe(false);
  });

  it("is not for personas", async () => {
    const attempt = moderateStory(
      { actor: h.people.personaA, storyId, action: "hide", explanation: WHY },
      services(),
    );
    expect(await refusal(attempt)).toBe("forbidden");
    expect(await isHidden()).toBe(false);
  });
});

describe("what readers see of a discussion", () => {
  it("lists every source once, with its sentences in the order of the text", async () => {
    const LAST = "Most kod Kanjiže je zatvoren zbog pukotine, i to 14 dana.";
    const threadId = await openThread(
      `${CLOSED}\n\nTo je baš dugo. ${DETOUR}\n\nPutujem tuda svaki dan. ${LAST}`,
      [
        { source: first, sentence: LAST },
        { source: second, sentence: DETOUR },
        { source: first, sentence: `${CLOSED} To je baš dugo.` },
      ],
    );
    expect((await getThreadDetail(db, threadId))?.sources).toMatchObject([
      {
        id: first,
        publisher: "dnevnik",
        title: "Zatvoren most kod Kanjiže",
        sentences: [`${CLOSED} To je baš dugo.`, LAST],
      },
      { id: second, publisher: "portal", sentences: [DETOUR] },
    ]);
  });

  it("a hidden comment does not show what it cited", async () => {
    const threadId = await openThread();
    const shown = await reply(threadId, `${DETOUR} Meni je to predaleko.`, [
      { source: second, sentence: DETOUR },
    ]);
    const hidden = await reply(threadId, `${DETOUR} Zar nema bliže?`, [
      { source: second, sentence: DETOUR },
    ]);
    await moderateContent(
      {
        actor: admin,
        targetType: "comment",
        targetId: hidden,
        action: "hide",
        explanation: "Komentar ponavlja ono što je već rečeno.",
      },
      services(),
    );
    const { roots } = await loadCommentTree(db, threadId);
    const sourcesOf = (id: string) => roots.find((node) => node.id === id)?.sources;
    expect(sourcesOf(shown)).toMatchObject([{ id: second, sentences: [DETOUR] }]);
    expect(sourcesOf(hidden)).toEqual([]);
  });

  it("marks a thread once its story has got a new article or a new note", async () => {
    const threadId = await openThread();
    const isMarked = async () => (await getThreadDetail(db, threadId))?.hasLaterNews;
    expect(await isMarked()).toBe(false);

    h.clock.advance(HOUR);
    const later = { source: "portal", title: "Most ostaje zatvoren", storyId };
    await addArticle(db, { ...later, at: h.clock.now() });
    expect(await isMarked()).toBe(true);
    const { items } = await listThreads(db, { sort: "novo" });
    expect(items.map(({ id, hasLaterNews }) => [id, hasLaterNews])).toEqual([
      [threadId, true],
      [h.threadId, false],
    ]);
    // Nobody can read the article any more, so nothing is new.
    await switchSource(db, "portal", false);
    expect(await isMarked()).toBe(false);

    const note = { storyId, communityId: h.communityId, createdAt: h.clock.now() };
    await addNote(db, { ...note, status: "rejected" });
    expect(await isMarked()).toBe(false);
    await addNote(db, { ...note, points: [{ text: CLOSED, articleIds: [first] }] });
    expect(await isMarked()).toBe(true);
  });

  it("an article counts from when the forum found it, not from its own time", async () => {
    const threadId = await openThread();
    const older = await addArticle(db, {
      source: "portal",
      title: "Pukotina na mostu primećena još juče",
      at: hoursAgo(20),
      storyId,
    });
    const retrievedAt = new Date(h.clock.now().getTime() + HOUR);
    await db.update(articles).set({ retrievedAt }).where(eq(articles.id, older));
    expect((await getThreadDetail(db, threadId))?.hasLaterNews).toBe(true);
    expect((await getStory(db, storyId))?.lead).toMatchObject({ id: older, retrievedAt });
  });

  it("the story stands beside its thread for as long as a source is on", async () => {
    await openThread();
    h.clock.advance(400 * HOUR);
    expect(await getStory(db, storyId)).toMatchObject({
      lead: { id: first },
      note: { points: [{ text: CLOSED }, { text: DETOUR }] },
    });
    await switchSource(db, "dnevnik", false);
    expect(await getStory(db, storyId)).toMatchObject({ lead: { id: second }, note: null });
    await switchSource(db, "portal", false);
    expect(await getStory(db, storyId)).toBeNull();
  });
});

describe("what the administrator sees of a discussion", () => {
  it("lists the discussed stories, and points out one that has become sensitive", async () => {
    const discussed = () =>
      listStories(db, { since: hoursAgo(72), hidden: false, discussed: true });
    expect(await discussed()).toEqual([]);
    const threadId = await openThread();
    const calm = await discussed();
    expect(calm).toMatchObject([
      {
        id: storyId,
        thread: { id: threadId, title: "Most kod Kanjiže: kuda sada?", commentCount: 0 },
      },
    ]);
    expect(calm.map(hasSensitiveThread)).toEqual([false]);

    const crash = { title: "Dvoje poginulo kod zatvorenog mosta", excerpt: "" };
    await changeArticle(db, second, { ...crash, at: h.clock.now() });
    expect((await discussed()).map(hasSensitiveThread)).toEqual([true]);
    await db.update(threads).set({ status: "hidden" }).where(eq(threads.id, threadId));
    expect((await discussed()).map(hasSensitiveThread)).toEqual([false]);
  });

  it("a stopped draft comes with its story and the words at fault", async () => {
    const body = `${CLOSED} Petar Radenović je to najavio još juče.`;
    const drafted = await createThread(
      {
        actor: h.people.personaA,
        actionKey: "test:most",
        communitySlug: h.people.communitySlug,
        title: "Most kod Kanjiže: kuda sada?",
        body,
        citations: [{ source: first, sentence: CLOSED }],
        storyId,
      },
      services(),
    );
    expect(drafted.status).toBe("quarantined");
    const [action] = await listQuarantinedActions(db);
    expect(action).toMatchObject({ storyId, payload: { body } });
    expect(action?.gateReport?.problems).toContainEqual({
      code: "person_without_source",
      detail: "Petar Radenović",
    });
  });
});

describe("the cleanup of old news", () => {
  it("leaves a discussed story whole, so that its note still stands", async () => {
    const other = await addStory(db, [
      { source: "radio", title: "Otvorena izložba u Zrenjaninu", at: hoursAgo(2) },
    ]);
    const threadId = await openThread();
    h.clock.advance((h.config.news.retentionDays + 1) * 24 * HOUR);
    const { clock, config } = h;
    expect(await runCleanup("cleanup-news", { db, clock, config })).toMatchObject({
      articles: 1,
      stories: 1,
    });
    expect(await db.$count(stories, eq(stories.id, other.storyId))).toBe(0);
    // Only the first of the two articles is cited in the thread.
    expect(await getStory(db, storyId)).toMatchObject({
      others: [{ id: second }],
      note: { points: [{ text: CLOSED }, { text: DETOUR }] },
      thread: { id: threadId },
    });
  });
});
