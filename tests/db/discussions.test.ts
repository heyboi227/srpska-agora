import { asc, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import {
  agentActions,
  citations,
  comments,
  communities,
  threads,
  threadSummaries,
} from "@/lib/db/schema";
import { SYSTEM_ACTOR } from "@/lib/domain/actors";
import { createCommunity } from "@/lib/domain/communities";
import { addComment } from "@/lib/domain/comments";
import { reviseOwnContent } from "@/lib/domain/revisions";
import { createThread } from "@/lib/domain/threads";
import { executeActionJob } from "@/lib/jobs/handlers";
import type { ActionJobPayload } from "@/lib/jobs/types";
import { setNoteRemoved, setStoryHidden } from "@/lib/news/stories";
import {
  ProviderCallError,
  ZERO_USAGE,
  type GenerationResult,
  type QuotedCitation,
} from "@/lib/providers/types";
import { testDb } from "./helpers";
import { jobHarness, type JobHarness } from "./jobs-fixture";
import { addArticle, addNote, addStory, changeArticle, newsConfig } from "./news-fixture";

const db = testDb();
const HOUR = 3_600_000;

let h: JobHarness;
beforeEach(async () => {
  h = await jobHarness(db, { config: newsConfig() });
});

const hoursAgo = (hours: number) => new Date(h.clock.now().getTime() - hours * HOUR);
const services = () => h.deps().buildContext(h.config);

/** One invented event in the words of two publishers, and the forum's note about it. */
const CLOSED = "Zbog pukotine je zatvoren most kod Kanjiže, a popravka će trajati 14 dana.";
const DETOUR = "Direktorka puteva Mara Vidojev kaže da se Tisa do tada prelazi kod Sente.";
const UNCLEAR = "Nije rečeno od čega je pukotina nastala.";
/** What a publisher makes of its first report, so that the note no longer stands. */
const OPEN_AGAIN = { title: "Most kod Kanjiže ostaje otvoren", excerpt: "" };

async function addBridge(note: Partial<Parameters<typeof addNote>[1]> = {}) {
  const { storyId, articleIds } = await addStory(db, [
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
  const [first = "", second = ""] = articleIds;
  await addNote(db, {
    storyId,
    communityId: h.communityId,
    points: [
      { text: CLOSED, articleIds: [first] },
      { text: DETOUR, articleIds: [first, second] },
    ],
    unclear: UNCLEAR,
    createdAt: hoursAgo(1),
    ...note,
  });
  return { storyId, first, second };
}

const written = (
  body: string,
  quotes: readonly [source: string, sentence: string][],
  title?: string,
): GenerationResult => ({
  title,
  body,
  script: "Latin",
  citations: quotes.map(([source, sentence]) => ({ source, sentence })),
  usage: ZERO_USAGE,
  provider: "mock",
  model: "mock-deterministic-v1",
});

const QUESTION = "Kuda vi idete dok most ne proradi?";
const opening = (extra = "") =>
  written(`${CLOSED} ${QUESTION}${extra}`, [["S1", CLOSED]], "Most kod Kanjiže: kuda sada?");

const planThread = (storyId: string | null, over: Partial<ActionJobPayload> = {}) =>
  h.plan("thread", {
    personaId: h.people.personaBId,
    threadId: null,
    targetId: storyId,
    intent: "introduce_topic",
    ...over,
  });
const run = async (payload: Promise<ActionJobPayload>) =>
  executeActionJob(await payload, h.deps());

/** The thread about the story, opened the way the scheduler has it opened. */
async function openThread(storyId: string): Promise<string> {
  h.gen.script = () => opening();
  const { outcome, resultId, code } = await run(planThread(storyId));
  if (outcome !== "published" || !resultId) throw new Error(`No thread: ${code}`);
  h.gen.script = null;
  h.gen.requests.length = 0;
  h.val.requests.length = 0;
  h.clock.advance(HOUR);
  return resultId;
}

/** An ordinary thread, published as written, like those of the demo. */
async function publishThread(actionKey: string, title: string): Promise<string> {
  const body = "Zanima me kako to izgleda kod vas i šta biste vi uradili drugačije.";
  const { communitySlug, personaA: actor } = h.people;
  const created = await createThread(
    { actor, actionKey, communitySlug, title, body },
    services(),
  );
  if (created.status !== "published") throw new Error(`No thread: ${created.codes.join()}`);
  return created.id;
}

const planReply = (threadId: string, over: Partial<ActionJobPayload> = {}) =>
  h.plan("reply", {
    personaId: h.people.personaAId,
    threadId,
    targetType: "thread",
    targetId: threadId,
    intent: "add_context",
    ...over,
  });

const citedBy = (targetId: string) =>
  db
    .select({ articleId: citations.articleId, sentence: citations.claimExcerpt })
    .from(citations)
    .where(eq(citations.targetId, targetId))
    .orderBy(asc(citations.claimExcerpt), asc(citations.articleId));

const threadOf = async (id: string | null) => {
  const [row] = await db
    .select()
    .from(threads)
    .where(eq(threads.id, id ?? ""));
  return row;
};
const actionOf = async (id: string | null) => {
  const [row] = await db
    .select()
    .from(agentActions)
    .where(eq(agentActions.id, id ?? ""));
  return row;
};

describe("a thread about a story", () => {
  it("is written from the report alone and names the source of every sentence", async () => {
    const { storyId, first, second } = await addBridge();
    h.gen.script = () =>
      written(
        `${CLOSED} ${DETOUR} ${QUESTION}`,
        [
          ["S1", CLOSED],
          // A quotation may come shortened and in other letters.
          ["S2", "direktorka puteva Mara Vidojev kaže da se Tisa do tada prelazi"],
          ["S1", DETOUR],
        ],
        "Most kod Kanjiže: kuda sada?",
      );
    const { outcome, resultId, actionId } = await run(planThread(storyId));

    expect(outcome).toBe("published");
    expect(await threadOf(resultId)).toMatchObject({ storyId, isPartyPolitical: false });
    expect(await citedBy(resultId ?? "")).toEqual(
      [
        { articleId: first, sentence: DETOUR },
        { articleId: second, sentence: DETOUR },
        { articleId: first, sentence: CLOSED },
      ].toSorted(
        (a, b) =>
          a.sentence.localeCompare(b.sentence) || a.articleId.localeCompare(b.articleId),
      ),
    );
    expect(await actionOf(actionId)).toMatchObject({ targetId: storyId });

    const [request] = h.gen.requests;
    expect(request?.context.facts).toBeUndefined();
    expect(request?.context.story).toMatchObject({
      sources: [
        { id: "S1", publisher: "dnevnik", isNew: false },
        { id: "S2", publisher: "portal", isNew: false },
      ],
      report: [
        { text: CLOSED, evidenceIds: ["S1"] },
        { text: DETOUR, evidenceIds: ["S1", "S2"] },
      ],
      unclear: UNCLEAR,
    });
    // The publishers' own words, headlines included, go to the writer of the note and no further.
    const asked = JSON.stringify([h.gen.requests, h.val.requests]);
    for (const words of ["u nosaču", "Zatvoren most kod Kanjiže", "Preko Tise kod Sente"]) {
      expect(asked).not.toContain(words);
    }

    expect(h.val.requests).toMatchObject([
      {
        kind: "thread",
        context: { inheritsTopic: true },
        evidence: [{ id: first }, { id: second }],
        claims: [
          { text: CLOSED, evidenceIds: [first] },
          { text: DETOUR, evidenceIds: [second, first] },
        ],
        news: { unclear: UNCLEAR },
      },
    ]);
  });

  it("is the only one about it", async () => {
    const { storyId } = await addBridge();
    await openThread(storyId);
    expect(await run(planThread(storyId))).toMatchObject({
      outcome: "skipped",
      code: "story_has_thread",
    });
    expect(h.gen.requests).toEqual([]);
  });

  it("needs a story the forum may talk about, and nothing is paid for before that", async () => {
    const { storyId, first } = await addBridge();
    const refused = async (change: () => Promise<unknown> | void) => {
      await change();
      const { outcome, code } = await run(planThread(storyId));
      expect(h.gen.requests).toEqual([]);
      return [outcome, code];
    };
    const now = h.clock.now();
    const by = { accountId: h.people.personaA.accountId, now };
    const closed = ["skipped", "story_closed"];
    const { runtime, news } = h.config;

    expect(await refused(() => void (runtime.mode = "mock"))).toEqual(closed);
    runtime.mode = "live";
    expect(await refused(() => void (news.readFeeds = false))).toEqual(closed);
    news.readFeeds = true;
    expect(await refused(() => setStoryHidden(db, { storyId, hidden: true, ...by }))).toEqual(
      closed,
    );
    await setStoryHidden(db, { storyId, hidden: false, ...by });
    expect(await refused(() => setNoteRemoved(db, { storyId, removed: true, ...by }))).toEqual(
      closed,
    );
    await setNoteRemoved(db, { storyId, removed: false, ...by });
    expect(
      await refused(() => changeArticle(db, first, { ...OPEN_AGAIN, at: h.clock.now() })),
    ).toEqual(closed);
  });

  it("waits until somebody has read the latest report", async () => {
    const { storyId, first } = await addBridge();
    await addArticle(db, {
      source: "dnevnik",
      title: "Kod mosta traže vozača kamiona",
      at: h.clock.now(),
      storyId,
    });
    const planned = () => run(planThread(storyId));
    expect(await planned()).toMatchObject({ outcome: "skipped", code: "story_closed" });
    expect(h.gen.requests).toEqual([]);

    await addNote(db, {
      storyId,
      communityId: h.communityId,
      points: [{ text: CLOSED, articleIds: [first] }],
      createdAt: h.clock.now(),
    });
    h.gen.script = () => opening();
    expect(await planned()).toMatchObject({ outcome: "published" });
  });

  it("belongs where the note puts it, also when a new note says otherwise", async () => {
    await createCommunity(
      {
        actor: SYSTEM_ACTOR,
        slug: "putevi",
        name: "Putevi",
        description: "Mostovi i putevi u Srbiji.",
        rules: "Navedite izvor.",
      },
      services(),
    );
    const [roads] = await db.select().from(communities).where(eq(communities.slug, "putevi"));
    const { storyId } = await addBridge({ communityId: roads?.id });
    expect(await run(planThread(storyId))).toMatchObject({ code: "content_changed" });
    expect(h.gen.requests).toEqual([]);
  });

  it("is dropped when the administrator hides the story while the text is checked", async () => {
    const { storyId } = await addBridge();
    const before = await db.$count(threads);
    h.val.meanwhile = () =>
      setStoryHidden(db, {
        storyId,
        hidden: true,
        accountId: h.people.personaA.accountId,
        now: h.clock.now(),
      });
    h.gen.script = () => opening();
    expect(await run(planThread(storyId))).toMatchObject({
      outcome: "skipped",
      code: "story_closed",
    });
    expect(await db.$count(threads)).toBe(before);
  });

  it("is dropped when another one about the story comes first", async () => {
    const { storyId, first } = await addBridge();
    h.val.meanwhile = () =>
      createThread(
        {
          actor: h.people.personaA,
          actionKey: "fx:first",
          communitySlug: h.people.communitySlug,
          title: "Preko Tise kod Sente",
          body: `${CLOSED} ${QUESTION}`,
          citations: [{ source: first, sentence: CLOSED }],
          storyId,
        },
        services(),
      );
    h.gen.script = () => opening();
    expect(await run(planThread(storyId))).toMatchObject({
      outcome: "skipped",
      code: "story_has_thread",
    });
    expect(await db.$count(threads, eq(threads.storyId, storyId))).toBe(1);
  });

  it("may sound like an ordinary thread, because the story has only this one", async () => {
    const { storyId } = await addBridge();
    await publishThread("fx:alike", "Most kod Kanjiže u Srbiji: kuda sada?");
    h.gen.script = () => opening();
    expect(await run(planThread(storyId))).toMatchObject({ outcome: "published" });
    expect(h.gen.requests).toHaveLength(1);
  });

  it("is corrected once, with the words at fault, and the corrected text counts", async () => {
    const { storyId } = await addBridge();
    h.gen.script = (request) => opening(request.repair ? "" : " Pitajte Nemanju Kostića.");
    const { outcome, resultId, actionId } = await run(planThread(storyId));
    expect(outcome).toBe("published");
    expect((await threadOf(resultId))?.body).toBe(`${CLOSED} ${QUESTION}`);
    expect(h.gen.requests[1]?.repair?.problems).toEqual([
      { code: "unknown_name", detail: "Kostića" },
      { code: "person_without_source", detail: "Nemanju Kostića" },
    ]);
    // The first draft cost no paid check.
    expect(h.val.requests).toHaveLength(1);
    expect((await actionOf(actionId))?.payload).toMatchObject({
      body: `${CLOSED} ${QUESTION}`,
      citations: [{ sentence: CLOSED }],
    });
  });

  it("stays in quarantine when the correction is no better, and the reasons with it", async () => {
    const { storyId } = await addBridge();
    h.gen.script = () => opening(" Prelazi 45.000 vozila.");
    const { outcome, code, actionId } = await run(planThread(storyId));
    expect({ outcome, code }).toEqual({ outcome: "quarantined", code: "unknown_number" });
    expect(h.gen.requests).toHaveLength(2);
    expect(h.val.requests).toEqual([]);
    expect((await actionOf(actionId))?.gateReport).toMatchObject({
      problems: [{ code: "unknown_number", detail: "45000" }],
    });
  });

  it("is not corrected while paid corrections are off", async () => {
    const { storyId } = await addBridge();
    h.config.runtime.maxPaidContentRepairs = 0;
    h.gen.script = () => opening(" Prelazi 45.000 vozila.");
    expect(await run(planThread(storyId))).toMatchObject({ outcome: "quarantined" });
    expect(h.gen.requests).toHaveLength(1);
  });

  it("is judged as it is when the correction cannot be written", async () => {
    const { storyId } = await addBridge();
    h.gen.script = ({ repair }) => {
      if (repair) throw new ProviderCallError("busy", "not_billed", true, { status: 503 });
      return opening(" Prelazi 45.000 vozila.");
    };
    expect(await run(planThread(storyId))).toMatchObject({
      outcome: "quarantined",
      code: "unknown_number",
    });
    expect(h.gen.requests).toHaveLength(2);
  });

  it("a retry goes on with the corrected text and pays for no other", async () => {
    const { storyId } = await addBridge();
    h.gen.script = (request) => opening(request.repair ? "" : " Pitajte Nemanju Kostića.");
    const payload = await planThread(storyId);
    h.val.failWith = new ProviderCallError("busy", "not_billed", true, { status: 503 });
    await expect(executeActionJob(payload, h.deps())).rejects.toThrow("busy");
    h.val.failWith = null;
    const { outcome, resultId } = await executeActionJob(payload, h.deps({ attempt: 2 }));
    expect(outcome).toBe("published");
    expect((await threadOf(resultId))?.body).toBe(`${CLOSED} ${QUESTION}`);
    expect(h.gen.requests).toHaveLength(2);
  });
});

describe("a side in politics", () => {
  /** The report knows of no party. */
  const VIEW = "Za puteve Vojvodine nije bilo novca ni pod SNS-om, a neće ga biti ni sada.";
  const answer = async (threadId: string) => {
    h.gen.script = () => written(`${CLOSED} ${VIEW}`, [["S1", CLOSED]]);
    return run(planReply(threadId));
  };

  it("an author with one may bring it into a discussion about news", async () => {
    const threadId = await openThread((await addBridge()).storyId);
    expect(await answer(threadId)).toMatchObject({ outcome: "published" });
    expect(h.gen.requests).toMatchObject([
      { persona: { politics: expect.stringMatching(/^Autonomaškinja: Vojvodina/) } },
    ]);
    expect(h.val.requests).toMatchObject([{ kind: "comment", takesSides: true }]);
  });

  it("a neutral one keeps to the news", async () => {
    h.config.personas.takePoliticalSides = false;
    const threadId = await openThread((await addBridge()).storyId);
    expect(await answer(threadId)).toMatchObject({ outcome: "quarantined" });
    expect(h.gen.requests[0]?.persona).not.toHaveProperty("politics");
    expect(h.gen.requests[1]?.repair?.problems).toEqual([
      { code: "unknown_name", detail: "SNS" },
    ]);
    // Nothing was paid for the check of a text that the free ones refuse.
    expect(h.val.requests).toEqual([]);
  });
});

describe("the share of party politics", () => {
  beforeEach(() => {
    h.config.personas.takePoliticalSides = false;
  });

  it("is open while the personas take sides", async () => {
    h.config.personas.takePoliticalSides = true;
    const { storyId } = await addBridge({ isPartyPolitical: true });
    h.gen.script = () => opening();
    const aboutNews = await run(planThread(storyId));
    h.clock.advance(HOUR);
    h.gen.script = () =>
      written("Zanima me kako stranke biraju kandidate.", [], "Ko vodi listu u Zrenjaninu?");
    const byItsWords = await run(planThread(null, { personaId: h.people.personaAId }));
    for (const { outcome, resultId } of [aboutNews, byItsWords]) {
      expect(outcome).toBe("published");
      expect((await threadOf(resultId))?.isPartyPolitical).toBe(true);
    }
  });

  it("a story about parties waits until there is room for it", async () => {
    const { storyId } = await addBridge({ isPartyPolitical: true });
    // The community has one thread; with this one, half of them would be about parties.
    expect(await run(planThread(storyId))).toMatchObject({
      outcome: "skipped",
      code: "party_politics_limit",
    });
    expect(h.gen.requests).toEqual([]);

    await publishThread("fx:second", "Kako čuvate paprike preko zime u Banatu?");
    h.gen.script = () => opening();
    const { outcome, resultId } = await run(planThread(storyId));
    expect(outcome).toBe("published");
    expect((await threadOf(resultId))?.isPartyPolitical).toBe(true);
  });

  it("holds for every other thread by its words, and a correction may change the topic", async () => {
    const PARTIES = {
      title: "Ko vodi listu na lokalnim izborima u Zrenjaninu?",
      body: "Zanima me kako stranke biraju kandidate u manjim mestima.",
    };
    const PRESERVES = {
      title: "Turšija u Zrenjaninu: ko još kiseli paradajz?",
      body: "Zanima me kako kiselite zeleni paradajz i koliko dugo stoji u podrumu.",
    };
    h.gen.script = ({ repair }) => {
      const { title, body } = repair ? PRESERVES : PARTIES;
      return written(body, [], title);
    };
    const { outcome, resultId } = await run(planThread(null));
    expect(outcome).toBe("published");
    expect(await threadOf(resultId)).toMatchObject({
      title: PRESERVES.title,
      isPartyPolitical: false,
    });
    expect(h.gen.requests[1]?.repair?.problems).toEqual([{ code: "party_politics_limit" }]);

    h.clock.advance(HOUR);
    h.gen.script = () => written(PARTIES.body, [], PARTIES.title);
    // Two others within the week make room for it.
    const second = await run(planThread(null, { personaId: h.people.personaAId }));
    expect(second.outcome).toBe("published");
    expect((await threadOf(second.resultId))?.isPartyPolitical).toBe(true);
  });

  it("does not hold for the threads of the demo", async () => {
    const id = await publishThread("fx:parties", "Ko vodi listu na lokalnim izborima u Nišu?");
    expect((await threadOf(id))?.isPartyPolitical).toBe(true);
  });
});

describe("a reply under a story", () => {
  it("knows the story and what was said, and cites sentence by sentence", async () => {
    const { storyId, second } = await addBridge();
    const threadId = await openThread(storyId);
    h.gen.script = () =>
      written(`${DETOUR} Meni je to dvadeset minuta više.`, [["S2", DETOUR]]);
    const { outcome, resultId } = await run(planReply(threadId));
    expect(outcome).toBe("published");
    expect(await citedBy(resultId ?? "")).toEqual([{ articleId: second, sentence: DETOUR }]);
    expect(h.gen.requests[0]?.context).toMatchObject({
      threadBody: `${CLOSED} ${QUESTION}`,
      story: { report: [{ text: CLOSED }, { text: DETOUR }] },
    });
    expect(h.val.requests).toMatchObject([{ kind: "comment", news: { unclear: UNCLEAR } }]);
  });

  it("names nobody without a source, the report's own people included", async () => {
    const { storyId } = await addBridge();
    const threadId = await openThread(storyId);
    h.gen.script = () => written("Mara Vidojev bi mogla da kaže i nešto više.", []);
    expect(await run(planReply(threadId))).toMatchObject({
      outcome: "quarantined",
      code: "person_without_source",
    });
  });

  it("may take up what others have said there, but not what has been hidden", async () => {
    const { storyId } = await addBridge();
    const threadId = await openThread(storyId);
    const said = await addComment(
      {
        actor: h.people.personaB,
        actionKey: "fx:said",
        threadId,
        body: "Kod nas se to rešava splavom, pa ko stigne.",
      },
      services(),
    );
    // Without a source this number would not get into the thread today.
    const set = (values: Partial<typeof comments.$inferInsert>) =>
      db
        .update(comments)
        .set(values)
        .where(eq(comments.id, said.status === "published" ? said.id : ""));
    await set({ body: "Preko njega dnevno prođe 45.000 vozila.", status: "hidden" });
    h.gen.script = () => written("Meni 45.000 vozila zvuči kao previše za naš kraj.", []);
    expect(await run(planReply(threadId))).toMatchObject({
      outcome: "quarantined",
      code: "unknown_number",
    });
    await set({ status: "published" });
    expect(await run(planReply(threadId))).toMatchObject({ outcome: "published" });
  });

  it("learns what is new since the thread began, until somebody has said it", async () => {
    const { storyId, first, second } = await addBridge();
    const threadId = await openThread(storyId);
    const newOnes = () =>
      h.gen.requests.at(-1)?.context.story?.sources.map(({ isNew }) => isNew);

    h.gen.script = () => written("Kod nas se to rešava splavom, pa ko stigne.", []);
    await run(planReply(threadId));
    expect(newOnes()).toEqual([false, false]);

    const LONGER = "Popravka mosta trajaće 21 dan, a ne 14.";
    const third = await addArticle(db, {
      source: "portal",
      title: "Most kod Kanjiže tek za tri nedelje",
      at: hoursAgo(0.5),
      storyId,
    });
    await addNote(db, {
      storyId,
      communityId: h.communityId,
      points: [
        { text: CLOSED, articleIds: [first] },
        { text: DETOUR, articleIds: [first, second] },
        { text: LONGER, articleIds: [third] },
      ],
      createdAt: h.clock.now(),
    });
    h.clock.advance(HOUR);
    h.gen.script = () =>
      written(`${LONGER} Ko je planirao put, neka računa na to.`, [["S3", LONGER]]);
    expect(await run(planReply(threadId))).toMatchObject({ outcome: "published" });
    expect(newOnes()).toEqual([false, false, true]);

    h.clock.advance(HOUR);
    h.gen.script = () => written("Ja sam ipak za splav.", []);
    await run(planReply(threadId));
    expect(newOnes()).toEqual([false, false, false]);
  });

  it("waits while the forum may not talk about the story", async () => {
    const { storyId, first } = await addBridge();
    const threadId = await openThread(storyId);
    await changeArticle(db, first, { ...OPEN_AGAIN, at: h.clock.now() });
    expect(await run(planReply(threadId))).toMatchObject({
      outcome: "skipped",
      code: "story_closed",
    });
    expect(h.gen.requests).toEqual([]);
  });
});

describe("a correction of a published text", () => {
  const cite = (source: string, sentence: string): QuotedCitation => ({ source, sentence });
  const revise = (
    threadId: string,
    expectedRevision: number,
    over: { body: string; citations?: QuotedCitation[] },
  ) =>
    reviseOwnContent(
      {
        actor: h.people.personaB,
        actionKey: `fx:revision:${expectedRevision}:${over.body.length}`,
        targetType: "thread",
        targetId: threadId,
        expectedRevision,
        reason: "Dopuna teksta.",
        ...over,
      },
      services(),
    );

  it("cites anew, and what it no longer says is cited no longer", async () => {
    const { storyId, first, second } = await addBridge();
    const threadId = await openThread(storyId);
    expect(await citedBy(threadId)).toEqual([{ articleId: first, sentence: CLOSED }]);
    expect(
      await revise(threadId, 1, {
        body: `${DETOUR} ${QUESTION}`,
        citations: [cite(second, DETOUR)],
      }),
    ).toMatchObject({ status: "published" });
    expect(await citedBy(threadId)).toEqual([{ articleId: second, sentence: DETOUR }]);
    expect((await threadOf(threadId))?.title).toBe("Most kod Kanjiže: kuda sada?");
  });

  it("leaves a sentence that stays with its source, whether it names it again or not", async () => {
    const { storyId, first, second } = await addBridge();
    const threadId = await openThread(storyId);
    const revised = { body: `${DETOUR} ${CLOSED}`, citations: [cite(second, DETOUR)] };
    expect(await revise(threadId, 1, revised)).toMatchObject({ status: "published" });
    expect(await citedBy(threadId)).toEqual([
      { articleId: second, sentence: DETOUR },
      { articleId: first, sentence: CLOSED },
    ]);
  });

  it("holds such a sentence against what the report says by now", async () => {
    const { storyId, first } = await addBridge();
    const threadId = await openThread(storyId);
    const createdAt = h.clock.now();
    const text = CLOSED.replace("14", "10");
    await changeArticle(db, first, {
      title: "Zatvoren most kod Kanjiže",
      excerpt: text,
      at: createdAt,
    });
    const { communityId } = h;
    await addNote(db, {
      storyId,
      communityId,
      points: [{ text, articleIds: [first] }],
      createdAt,
    });
    expect(await revise(threadId, 1, { body: CLOSED, citations: [] })).toMatchObject({
      status: "quarantined",
      codes: ["number_not_in_sources"],
    });
  });

  it("does not repeat what the report no longer says", async () => {
    const { storyId, second } = await addBridge();
    const threadId = await openThread(storyId);
    const points = [{ text: DETOUR, articleIds: [second] }];
    const { communityId } = h;
    await addNote(db, { storyId, communityId, points, createdAt: h.clock.now() });
    const revised = { body: `${DETOUR} ${CLOSED}`, citations: [cite(second, DETOUR)] };
    expect(await revise(threadId, 1, revised)).toMatchObject({
      status: "quarantined",
      codes: ["outdated_sentence"],
      report: { problems: [{ code: "outdated_sentence", detail: CLOSED }] },
    });
  });

  it("keeps the earlier citations when it brings none, as long as they still fit", async () => {
    const { storyId, first } = await addBridge();
    const threadId = await openThread(storyId);
    const kept = await revise(threadId, 1, { body: `${CLOSED} Hvala na odgovorima!` });
    expect(kept).toMatchObject({ status: "published" });
    expect(await citedBy(threadId)).toEqual([{ articleId: first, sentence: CLOSED }]);
    const dropped = await revise(threadId, 2, { body: `Hvala na odgovorima! ${QUESTION}` });
    expect(dropped).toMatchObject({
      status: "quarantined",
      codes: ["citation_not_in_text", "no_citation"],
    });
  });
});

describe("the summary of a discussion about news", () => {
  it("rests on the story and is held against it", async () => {
    const { storyId, first, second } = await addBridge();
    const threadId = await openThread(storyId);
    for (const [index, body] of ["Ja idem preko Sente.", "Meni je splav draži."].entries()) {
      await addComment(
        { actor: h.people.personaA, actionKey: `fx:reply:${index}`, threadId, body },
        services(),
      );
    }
    const summary = await run(h.plan("summary", { personaId: null, threadId }));
    expect(summary.outcome).toBe("published");
    const [row] = await db
      .select()
      .from(threadSummaries)
      .where(eq(threadSummaries.threadId, threadId));
    expect(row?.sourceArticleIds).toEqual([first, second]);
    expect(h.gen.requests.at(-1)?.context.story?.report).toHaveLength(2);
    expect(h.val.requests.at(-1)).toMatchObject({
      kind: "summary",
      claimedEvidenceIds: [first, second],
      news: { unclear: UNCLEAR },
    });
  });
});
