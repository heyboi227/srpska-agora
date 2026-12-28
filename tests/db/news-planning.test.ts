import { and, eq, isNotNull } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import {
  articles,
  citations,
  comments,
  personas,
  schedulerDecisions,
  storyNotes,
  threads,
} from "@/lib/db/schema";
import { addComment } from "@/lib/domain/comments";
import { createThread } from "@/lib/domain/threads";
import { executeActionJob } from "@/lib/jobs/handlers";
import { MemoryJobQueue } from "@/lib/jobs/memory-queue";
import { setStoryHidden } from "@/lib/news/stories";
import { listRecentDecisions } from "@/lib/queries/scheduler";
import { previewSchedulerTick, runSchedulerTick } from "@/lib/scheduler";
import { loadSnapshot } from "@/lib/scheduler/snapshot";
import { testDb } from "./helpers";
import { jobHarness, type JobHarness } from "./jobs-fixture";
import {
  addArticle,
  addNote,
  addSource,
  addStory,
  changeArticle,
  newsConfig,
  switchSource,
} from "./news-fixture";

const db = testDb();
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

let h: JobHarness;
beforeEach(async () => {
  h = await jobHarness(db, { config: newsConfig() });
});

const hoursAgo = (hours: number) => new Date(h.clock.now().getTime() - hours * HOUR);
const services = () => h.deps().buildContext(h.config);
const snapshot = () => loadSnapshot(db, h.config, h.clock.now());

const CLOSED = "Most kod Kanjiže zatvoren je zbog pukotine, a popravka traje 14 dana.";

/** A story by one publisher, with a note that repeats its headline unless told otherwise. */
async function addNews(
  title: string,
  {
    hours = 2,
    text = `${title}.`,
    note = {} as Partial<typeof storyNotes.$inferInsert> | null,
  },
) {
  const added = await addStory(db, [{ source: "dnevnik", title, at: hoursAgo(hours) }]);
  if (note) {
    await addNote(db, {
      storyId: added.storyId,
      communityId: h.communityId,
      points: [{ text, articleIds: added.articleIds }],
      createdAt: hoursAgo(Math.min(hours, 1)),
      ...note,
    });
  }
  return { storyId: added.storyId, articleId: added.articleIds[0] ?? "" };
}

const addBridge = () =>
  addNews("Zatvoren most kod Kanjiže, popravka 14 dana zbog pukotine", { text: CLOSED });

async function openThread(storyId: string, articleId: string, sentence = CLOSED) {
  const created = await createThread(
    {
      actor: h.people.personaA,
      actionKey: `fx:${storyId}`,
      communitySlug: h.people.communitySlug,
      title: "Kuda dok most ne radi?",
      body: `${sentence} Kuda vi idete do tada?`,
      citations: [{ source: articleId, sentence }],
      storyId,
    },
    services(),
  );
  if (created.status !== "published") throw new Error(`No thread: ${created.codes.join()}`);
  return created.id;
}

describe("what the scheduler knows about the news", () => {
  it("stories with a note and without a thread are topics for 72 hours", async () => {
    const bridge = await addNews("Zatvoren most kod Kanjiže", {
      hours: 71,
      note: { isPartyPolitical: true },
    });
    await addNews("Otvorena pijaca u Senti", { hours: 73 });
    await addNews("Biblioteka u Užicu radi nedeljom", { note: null });
    await addNews("Sudar kod Čačka", { note: { status: "headline_only", points: [] } });
    const hidden = await addNews("Novi vrtić u Vršcu", {});
    await setStoryHidden(db, {
      storyId: hidden.storyId,
      hidden: true,
      accountId: h.people.personaA.accountId,
      now: h.clock.now(),
    });

    const snap = await snapshot();
    expect(snap.storyTopics).toEqual([
      {
        storyId: bridge.storyId,
        communityId: h.communityId,
        isPartyPolitical: true,
        firstPublishedAt: hoursAgo(71),
        independentSources: 1,
        text: { title: "Zatvoren most kod Kanjiže", body: "Zatvoren most kod Kanjiže." },
      },
    ]);
    expect(snap.recentThreads).toEqual(
      new Map([[h.communityId, { total: 1, partyPolitical: 0 }]]),
    );

    // Real news is not for the personas of the demo.
    h.config.runtime.mode = "mock";
    expect(await snapshot()).toMatchObject({ storyTopics: [], storiesWithoutNote: [] });
  });

  it("a story with a report that nobody has read waits for a note and is no topic", async () => {
    const { storyId } = await addBridge();
    const state = async () => {
      const { storyTopics, storiesWithoutNote } = await snapshot();
      return [storyTopics, storiesWithoutNote].map((list) => list.length);
    };
    expect(await state()).toEqual([1, 0]);
    await addArticle(db, {
      source: "dnevnik",
      title: "Kod mosta traže vozača kamiona",
      at: hoursAgo(0.5),
      storyId,
    });
    expect(await state()).toEqual([0, 1]);
  });

  it("a story is a topic once, even when its thread is hidden", async () => {
    const { storyId, articleId } = await addBridge();
    const threadId = await openThread(storyId, articleId);
    const covered = { storyTopics: [], discussedTopics: [{ body: CLOSED }] };
    expect(await snapshot()).toMatchObject(covered);
    await db.update(threads).set({ status: "hidden" }).where(eq(threads.id, threadId));
    expect(await snapshot()).toMatchObject(covered);
  });

  it("what is being discussed gets the next note, also when it has left the home page", async () => {
    const { storyId, articleId } = await addNews("Zatvoren most kod Kanjiže", { hours: 40 });
    const threadId = await openThread(storyId, articleId, "Zatvoren most kod Kanjiže.");
    const market = await addNews("Otvorena pijaca u Senti", { note: null });
    const waiting = async () =>
      (await snapshot()).storiesWithoutNote.map(({ id, isDiscussed }) => [id, isDiscussed]);
    expect(await waiting()).toEqual([[market.storyId, false]]);

    await addStoryArticle(storyId, "Most kod Kanjiže tek za tri nedelje");
    expect(await waiting()).toEqual([
      [storyId, true],
      [market.storyId, false],
    ]);
    // Nobody waits for a note under a hidden thread or about a hidden story, and an old one is over.
    await db.update(threads).set({ status: "hidden" }).where(eq(threads.id, threadId));
    expect(await waiting()).toEqual([[market.storyId, false]]);
    await db.update(threads).set({ status: "published" }).where(eq(threads.id, threadId));
    const setHidden = (hidden: boolean) =>
      setStoryHidden(db, {
        storyId,
        hidden,
        accountId: h.people.personaA.accountId,
        now: h.clock.now(),
      });
    await setHidden(true);
    expect(await waiting()).toEqual([[market.storyId, false]]);
    await setHidden(false);
    h.clock.advance(33 * HOUR);
    expect((await waiting()).map(([id]) => id)).not.toContain(storyId);
  });

  it("a report about something discussed is read after an hour at the latest", async () => {
    const threadIds = new Map<string, string>();
    const discussed = async (title: string, report: { title: string; minutes: number }) => {
      const { storyId, articleId } = await addNews(title, {});
      threadIds.set(storyId, await openThread(storyId, articleId, `${title}.`));
      const at = new Date(h.clock.now().getTime() - report.minutes * MINUTE);
      await addArticle(db, { source: "dnevnik", title: report.title, at, storyId });
      return storyId;
    };
    const stateOf = async (storyId: string) =>
      (await snapshot()).threadsById.get(threadIds.get(storyId) ?? "")?.story;
    const bridge = await discussed("Zatvoren most kod Kanjiže", {
      title: "Kod mosta traže vozača kamiona",
      minutes: 20,
    });
    const market = await discussed("Otvorena pijaca u Senti", {
      title: "Pijaca u Senti radi i nedeljom",
      minutes: 50,
    });
    const { storyId: other } = await addNews("Novi vrtić u Vršcu", { hours: 9, note: null });
    const waiting = async () =>
      (await snapshot()).storiesWithoutNote.map(({ id, isUrgent }) => [id, isUrgent]);
    // The longest wait comes first.
    expect(await waiting()).toEqual([
      [market, false],
      [bridge, false],
      [other, false],
    ]);

    // Ten minutes in which chance brings no note, and then one is planned at once.
    const queue = new MemoryJobQueue(() => 0.5);
    const planned = async () => {
      await runSchedulerTick({ db, config: h.config, clock: h.clock, queue });
      h.clock.advance(MINUTE);
      const notes = eq(schedulerDecisions.kind, "note");
      const rows = await db
        .select({ storyId: schedulerDecisions.targetId })
        .from(schedulerDecisions)
        .where(notes);
      return rows.map(({ storyId }) => storyId);
    };
    for (let minute = 0; minute < 10; minute += 1) {
      expect(await stateOf(market)).toBe("open");
      expect(await planned()).toEqual([]);
    }
    expect((await waiting())[0]).toEqual([market, true]);
    // Until somebody has read the report, nobody goes on talking either.
    expect([await stateOf(market), await stateOf(bridge)]).toEqual(["closed", "open"]);
    expect(await planned()).toEqual([market]);
    for (let minute = 0; minute < 10; minute += 1) expect(await planned()).toEqual([market]);
    const writeAnew = () =>
      addNote(db, {
        storyId: market,
        communityId: h.communityId,
        points: [],
        createdAt: h.clock.now(),
      });
    await writeAnew();
    expect(await stateOf(market)).toBe("open");

    // A changed text is a new report, too.
    const [report] = await db.select().from(articles).where(eq(articles.storyId, market));
    const changed = { title: "Pijaca u Senti ipak ne radi nedeljom", excerpt: "" };
    await changeArticle(db, report?.id ?? "", { ...changed, at: h.clock.now() });
    h.clock.advance(59 * MINUTE);
    expect(await stateOf(market)).toBe("open");
    h.clock.advance(MINUTE);
    expect((await waiting()).find(([id]) => id === market)).toEqual([market, true]);
    expect(await stateOf(market)).toBe("closed");
    await writeAnew();
    expect(await stateOf(market)).toBe("open");
  });
});

describe("what may belong to a story that is discussed", () => {
  const FIRE = "Požar u skladištu boja kod Šapca, vatrogasci na terenu";
  const DEATH = "Šabac: poginuo čuvar u skladištu boja";

  // Enough other news for the words of one event to be telling.
  beforeEach(async () => {
    const elsewhere = [
      "Otvorena pijaca u Senti",
      "Novi vrtić u Vršcu",
      "Biblioteka u Užicu radi nedeljom",
      "Koncert na tvrđavi u Nišu",
      "Sneg na Zlatiboru",
      "Jeftinije karte za vozove do Subotice",
      "Izložba ćilima u Pirotu",
      "Tramvaji menjaju trasu preko Slavije",
    ];
    for (const title of elsewhere) await addNews(title, { hours: 20 });
  });

  it("silences it when people were hurt", async () => {
    const quiet = await addNews(FIRE, {});
    const topics = async () => (await snapshot()).storyTopics.map(({ storyId }) => storyId);
    expect(await topics()).toContain(quiet.storyId);
    const harm = await addNews(DEATH, { hours: 1, note: null });
    expect(await topics()).not.toContain(quiet.storyId);
    expect(await topics()).toHaveLength(8);

    const threadId = await openThread(quiet.storyId, quiet.articleId, `${FIRE}.`);
    const stateOf = async () => (await snapshot()).threadsById.get(threadId)?.story;
    expect(await stateOf()).toBe("closed");
    // What the administrator has hidden no longer counts, and neither does an old story.
    const setHidden = (hidden: boolean) =>
      setStoryHidden(db, {
        storyId: harm.storyId,
        hidden,
        accountId: h.people.personaA.accountId,
        now: h.clock.now(),
      });
    await setHidden(true);
    expect(await stateOf()).toBe("open");
    await setHidden(false);
    expect(await stateOf()).toBe("closed");
  });

  it("gets its note before the home page and the rest", async () => {
    h.config.news.maxFeaturedStories = 2;
    const discussed = await addNews(FIRE, {});
    await openThread(discussed.storyId, discussed.articleId, `${FIRE}.`);
    const onHomePage = await addNews("Nova linija autobusa do Rume", {
      hours: 0.2,
      note: null,
    });
    const ordinary = await addNews("Klizalište na Adi radi do marta", { hours: 1, note: null });
    const near = await addNews("Šabac: ugašen požar u skladištu boja", {
      hours: 1.5,
      note: null,
    });
    const waiting = async () =>
      (await snapshot()).storiesWithoutNote.map(({ id, isUrgent }) => [id, isUrgent]);
    expect(await waiting()).toEqual([
      [near.storyId, true],
      [onHomePage.storyId, false],
      [ordinary.storyId, false],
    ]);

    // Something new in the discussed story comes before it, but not once it has waited an hour.
    const update = { title: FIRE, excerpt: "Vatra je pod kontrolom." };
    await changeArticle(db, discussed.articleId, { ...update, at: h.clock.now() });
    const order = async () => (await waiting()).map(([id]) => id);
    expect((await order()).slice(0, 2)).toEqual([near.storyId, discussed.storyId]);
    await db
      .update(articles)
      .set({ retrievedAt: hoursAgo(0.5) })
      .where(eq(articles.id, near.articleId));
    expect((await order()).slice(0, 2)).toEqual([discussed.storyId, near.storyId]);
  });
});

describe("what became of the attempts of the day", () => {
  const tryAll = async (kind: "reply" | "revision", targetId: string) => {
    const outcomes = ["published", "quarantined", "skipped", "failed", "quarantined"] as const;
    for (const outcome of outcomes) {
      const { decisionId } = await h.plan(kind, { threadId: h.threadId, targetId });
      await db
        .update(schedulerDecisions)
        .set({ outcome })
        .where(eq(schedulerDecisions.id, decisionId));
    }
  };

  it("counts the replies in a thread that readers got and those that were stopped", async () => {
    await tryAll("reply", h.threadId);
    const counted = async () => (await snapshot()).repliesToday.get(h.threadId);
    expect(await counted()).toEqual({ published: 1, stopped: 2 });
    h.clock.advance(24 * HOUR);
    expect(await counted()).toBeUndefined();
  });

  it("counts the revisions of a comment that failed or were stopped", async () => {
    await tryAll("revision", h.commentId);
    const counted = async () => [...(await snapshot()).failuresToday];
    expect(await counted()).toEqual([[`revision:${h.commentId}`, 3]]);
    h.clock.advance(24 * HOUR);
    expect(await counted()).toEqual([]);
  });
});

describe("what the scheduler remembers of the threads about news", () => {
  it("the day's own, the one still being written, and those that came to nothing", async () => {
    const { storyId } = await addBridge();
    await h.plan("thread", { threadId: null });
    const { decisionId } = await h.plan("thread", { threadId: null, targetId: storyId });
    const today = async () => {
      const snap = await snapshot();
      return {
        threads: snap.usedToday.thread,
        aboutNews: snap.newsThreadsToday,
        beingWritten: [...snap.queuedThreadStories],
        failed: [...snap.failuresToday],
      };
    };
    expect(await today()).toEqual({
      threads: 2,
      aboutNews: 1,
      beingWritten: [storyId],
      failed: [],
    });
    await db
      .update(schedulerDecisions)
      .set({ outcome: "quarantined" })
      .where(eq(schedulerDecisions.id, decisionId));
    expect(await today()).toEqual({
      threads: 2,
      aboutNews: 1,
      beingWritten: [],
      failed: [[`thread:${storyId}`, 1]],
    });
  });

  it("a week of readable threads, by community, for the limit on party politics", async () => {
    const recent = async () => [...(await snapshot()).recentThreads];
    const setThread = (values: Partial<typeof threads.$inferInsert>) =>
      db.update(threads).set(values).where(eq(threads.id, h.threadId));
    await setThread({ isPartyPolitical: true });
    expect(await recent()).toEqual([[h.communityId, { total: 1, partyPolitical: 1 }]]);
    await setThread({ status: "hidden" });
    expect(await recent()).toEqual([]);
    await setThread({ status: "published", createdAt: hoursAgo(7 * 24 - 1) });
    expect(await recent()).toHaveLength(1);
    await setThread({ createdAt: hoursAgo(7 * 24 + 1) });
    expect(await recent()).toEqual([]);
  });
});

/** Another publisher writes about the story, half an hour ago. */
async function addStoryArticle(storyId: string, title: string) {
  await addSource(db, "portal");
  return addArticle(db, { source: "portal", title, at: hoursAgo(0.5), storyId });
}

describe("a thread behind its story", () => {
  const LONGER = "Popravka mosta trajaće tri nedelje, a ne 14 dana.";
  let storyId: string;
  let threadId: string;
  const stateOf = async () => (await snapshot()).threadsById.get(threadId)?.story;

  beforeEach(async () => {
    const bridge = await addBridge();
    storyId = bridge.storyId;
    threadId = await openThread(storyId, bridge.articleId);
    h.clock.advance(HOUR);
  });

  /** The note is written anew after another publisher joined. */
  async function tellMore() {
    const [before] = await db.select().from(storyNotes);
    const articleId = await addStoryArticle(storyId, "Most kod Kanjiže tek za tri nedelje");
    await addNote(db, {
      storyId,
      communityId: h.communityId,
      points: [...(before?.points ?? []), { text: LONGER, articleIds: [articleId] }],
      createdAt: h.clock.now(),
    });
    h.clock.advance(MINUTE);
    return articleId;
  }

  it("is closed while the forum may not discuss it", async () => {
    expect((await snapshot()).threadsById.get(h.threadId)?.story).toBe("none");
    expect(await stateOf()).toBe("open");
    const setHidden = (hidden: boolean) =>
      setStoryHidden(db, {
        storyId,
        hidden,
        accountId: h.people.personaA.accountId,
        now: h.clock.now(),
      });
    await setHidden(true);
    expect(await stateOf()).toBe("closed");
    await setHidden(false);
    await switchSource(db, "dnevnik", false);
    expect(await stateOf()).toBe("closed");
    await switchSource(db, "dnevnik", true);
    h.config.runtime.mode = "mock";
    expect(await stateOf()).toBe("closed");
    h.config.runtime.mode = "live";
    expect(await stateOf()).toBe("open");
  });

  it("has moved on until somebody cites what is new", async () => {
    const articleId = await tellMore();
    expect(await stateOf()).toBe("moved_on");
    const { topCandidates } = await previewSchedulerTick({ ...h, queue: null });
    expect(topCandidates.reply[0]).toMatchObject({ targetId: threadId, intent: "add_context" });

    const reply = await addComment(
      {
        actor: h.people.personaB,
        actionKey: "fx:news",
        threadId,
        body: `${LONGER} Ko je planirao put, neka računa na to.`,
        citations: [{ source: articleId, sentence: LONGER }],
      },
      services(),
    );
    expect(reply.status).toBe("published");
    expect(await stateOf()).toBe("open");
    // What nobody can read any more counts as unsaid.
    await db.update(comments).set({ status: "hidden" }).where(eq(comments.threadId, threadId));
    expect(await stateOf()).toBe("moved_on");
  });

  it("two attempts bring the news into the thread, or nobody does", async () => {
    await h.plan("reply", { threadId, targetType: "thread", targetId: threadId });
    h.clock.advance(MINUTE);
    await tellMore();
    const attempt = async (outcome: "published" | "quarantined" | "skipped") => {
      const { decisionId } = await h.plan("reply", {
        threadId,
        targetType: "thread",
        targetId: threadId,
      });
      await db
        .update(schedulerDecisions)
        .set({ outcome })
        .where(eq(schedulerDecisions.id, decisionId));
      return stateOf();
    };
    // The one from before the news does not count, and neither does one that never ran.
    expect(await attempt("skipped")).toBe("moved_on");
    expect(await attempt("quarantined")).toBe("moved_on");
    expect(await attempt("published")).toBe("open");
  });

  it("whoever tells one piece of news leaves two attempts for the next", async () => {
    const first = await tellMore();
    const detour = "Autobusi za Suboticu idu preko Novog Kneževca.";
    const second = await addArticle(db, {
      source: "dnevnik",
      title: "Autobusi za Suboticu preko Novog Kneževca",
      at: h.clock.now(),
      storyId,
    });
    await addNote(db, {
      storyId,
      communityId: h.communityId,
      points: [
        { text: LONGER, articleIds: [first] },
        { text: detour, articleIds: [second] },
      ],
      createdAt: h.clock.now(),
    });
    h.clock.advance(MINUTE);
    const attempt = async (outcome: "published" | "quarantined") => {
      const target = { threadId, targetType: "thread" as const, targetId: threadId };
      const { decisionId } = await h.plan("reply", target);
      await db
        .update(schedulerDecisions)
        .set({ outcome })
        .where(eq(schedulerDecisions.id, decisionId));
    };
    await attempt("published");
    const reply = await addComment(
      {
        actor: h.people.personaB,
        actionKey: "fx:first-news",
        threadId,
        body: `${LONGER} Ko je planirao put, neka računa na to.`,
        citations: [{ source: first, sentence: LONGER }],
      },
      services(),
    );
    expect(reply.status).toBe("published");
    await attempt("quarantined");
    expect(await stateOf()).toBe("moved_on");
    await attempt("quarantined");
    expect(await stateOf()).toBe("open");
  });

  it("after a day the news is no news", async () => {
    await tellMore();
    h.clock.advance(23 * HOUR);
    expect(await stateOf()).toBe("moved_on");
    h.clock.advance(HOUR);
    expect(await stateOf()).toBe("open");
  });

  it("a changed number is news, a new wording is not", async () => {
    const [article] = await db
      .select({ articleId: citations.articleId })
      .from(citations)
      .where(eq(citations.targetId, threadId));
    const retell = async (text: string, title: string) => {
      const articleId = article?.articleId ?? "";
      await changeArticle(db, articleId, { title, excerpt: "", at: h.clock.now() });
      await addNote(db, {
        storyId,
        communityId: h.communityId,
        points: [{ text, articleIds: [articleId] }],
        createdAt: h.clock.now(),
      });
      h.clock.advance(MINUTE);
      return stateOf();
    };
    expect(
      await retell(
        "Zbog pukotine 14 dana ne radi most kod Kanjiže.",
        "Most kod Kanjiže ne radi 14 dana",
      ),
    ).toBe("open");
    expect(
      await retell(
        "Zbog pukotine 21 dan ne radi most kod Kanjiže.",
        "Most kod Kanjiže ne radi 21 dan",
      ),
    ).toBe("moved_on");
  });
});

describe("a story from its first headline to the last word", () => {
  it("gets a note, a thread, a second note and a reply that tells what is new", async () => {
    // Slots enough for the whole life of a story within an afternoon, and two personas
    // who may say more than usual, in one thread and in one day.
    h.config.content.maxStoryNotesPerDay = 100;
    h.config.scheduler.maxThreadContributionsPerPersonaPerDay = 20;
    const [{ limits } = { limits: null }] = await db.select().from(personas);
    if (!limits) throw new Error("no persona");
    await db.update(personas).set({ limits: { ...limits, maxContentActionsPerDay: 50 } });
    const queue = new MemoryJobQueue(() => 0.5);
    const live = async (hours: number) => {
      for (let i = 0; i < hours * 60; i += 1) {
        await runSchedulerTick({ db, config: h.config, clock: h.clock, queue });
        const until = new Date(h.clock.now().getTime() + MINUTE);
        await queue.runDue(until, ({ payload }) => executeActionJob(payload, h.deps()), {
          setClock: (at) => at > h.clock.now() && h.clock.set(at),
          onDeadLetter: (job, error) => {
            throw new Error(`${job.kind} failed: ${String(error)}`);
          },
        });
        h.clock.set(until);
      }
    };
    const { storyId } = await addNews("Zatvoren most kod Kanjiže", { note: null });
    await live(3);
    const [thread] = await db.select().from(threads).where(isNotNull(threads.storyId));
    expect(thread).toMatchObject({ storyId, communityId: h.communityId });
    const opened = (await listRecentDecisions(db, 500)).filter(
      ({ kind, target }) => kind === "thread" && target.href !== null,
    );
    expect(opened).toMatchObject([
      {
        outcome: "published",
        target: { label: "vest: Zatvoren most kod Kanjiže" },
        resultHref: `/t/${thread?.id}`,
      },
    ]);

    const articleId = await addStoryArticle(storyId, "Kanjiža: preko mosta tek 18. januara");
    await live(2);
    const written = await db.select().from(storyNotes).orderBy(storyNotes.createdAt);
    expect(written.map(({ status }) => status)).toEqual(["published", "published"]);
    const telling = await db
      .select({ body: comments.body, sentence: citations.claimExcerpt })
      .from(citations)
      .innerJoin(comments, eq(comments.id, citations.targetId))
      .where(and(eq(citations.articleId, articleId), eq(comments.threadId, thread?.id ?? "")));
    expect(telling.length).toBeGreaterThan(0);
    for (const { body, sentence } of telling) expect(body).toContain(sentence);
  });
});
