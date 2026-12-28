import { and, asc, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import type { AgoraConfig } from "@/lib/config/schema";
import {
  agentActions,
  communities,
  providerRequests,
  schedulerDecisions,
  stories,
  storyNotes,
} from "@/lib/db/schema";
import { writeStoryNote } from "@/lib/domain/story-notes";
import { NOTE_CASES, noteCase } from "@/fixtures/story-notes";
import { executeActionJob } from "@/lib/jobs/handlers";
import { setNoteRemoved } from "@/lib/news/stories";
import { ProviderCallError } from "@/lib/providers/types";
import { listStories } from "@/lib/queries/stories";
import { SYSTEM_ACTOR } from "@/lib/domain/actors";
import { createCommunity } from "@/lib/domain/communities";
import { testDb } from "./helpers";
import { jobHarness, jobsConfig, type JobHarness } from "./jobs-fixture";
import { addArticle, addSource, addStory, changeArticle, switchSource } from "./news-fixture";

const db = testDb();
const HOUR = 3_600_000;

const newsConfig = (over: (config: AgoraConfig) => void = () => {}) =>
  jobsConfig((config) => {
    // Live rules with the mock's texts: only then does the forum write notes.
    config.runtime.mode = "live";
    config.news.readFeeds = true;
    over(config);
  });

let h: JobHarness;
beforeEach(async () => {
  h = await jobHarness(db, { config: newsConfig() });
});

const hoursAgo = (hours: number) => new Date(h.clock.now().getTime() - hours * HOUR);

/** One invented event in the words of two publishers. */
const DNEVNIK = {
  source: "dnevnik",
  title: "Zatvoren most kod Kanjiže",
  excerpt: "Most na Tisi zatvoren je zbog pukotine u nosaču. Popravka traje 14 dana.",
};
const PORTAL = {
  source: "portal",
  title: "Мост код Кањиже не ради две недеље",
  excerpt: "Путари су обуставили саобраћај. Најближи прелаз је код Сенте.",
};
const GOOD = {
  points: [
    {
      text: "Zbog pukotine je zatvoren most kod Kanjiže, a popravka će trajati 14 dana.",
      sourceIds: ["S1"],
    },
    { text: "Tisa se do tada najbliže prelazi kod Sente.", sourceIds: ["S1", "S2"] },
  ],
  unclear: "Nije rečeno od čega je pukotina nastala.",
  community: "kuhinja",
  sensitivity: [],
};

const addBridge = () =>
  addStory(db, [
    { ...DNEVNIK, at: hoursAgo(3) },
    { ...PORTAL, at: hoursAgo(2) },
  ]);

/** Plans a note job for the story, as the scheduler would, and runs it. */
async function writeNote(storyId: string) {
  const payload = await h.plan("note", {
    personaId: null,
    communityId: null,
    threadId: null,
    targetId: storyId,
  });
  const outcome = await executeActionJob(payload, h.deps());
  return { payload, outcome };
}

const rows = (storyId: string) =>
  db
    .select()
    .from(storyNotes)
    .where(eq(storyNotes.storyId, storyId))
    .orderBy(asc(storyNotes.createdAt));

const actionOf = async (actionKey: string) => {
  const [row] = await db
    .select()
    .from(agentActions)
    .where(eq(agentActions.actionKey, actionKey));
  return row;
};

const shown = async (storyId: string) =>
  (await listStories(db, { since: hoursAgo(72), hidden: false })).find(
    ({ id }) => id === storyId,
  );

const paidCalls = async (actionKey: string) =>
  (
    await db
      .select({ purpose: providerRequests.purpose })
      .from(providerRequests)
      .where(eq(providerRequests.actionKey, actionKey))
      .orderBy(asc(providerRequests.createdAt), providerRequests.id)
  )
    .map(({ purpose }) => purpose)
    .toSorted();

describe("writing a note", () => {
  it("stores the sentences with their articles, and readers see the publishers", async () => {
    h.notes.script = () => GOOD;
    const { storyId, articleIds } = await addBridge();
    const { payload, outcome } = await writeNote(storyId);

    const [note, ...more] = await rows(storyId);
    expect(more).toEqual([]);
    expect(note).toMatchObject({
      status: "published",
      points: [
        { text: GOOD.points[0]?.text, articleIds: [articleIds[0]] },
        { text: GOOD.points[1]?.text, articleIds },
      ],
      unclear: GOOD.unclear,
      communityId: h.communityId,
      isPartyPolitical: false,
      codes: [],
    });
    expect(note?.readArticles.map(({ id }) => id)).toEqual(articleIds);
    const action = await actionOf(payload.actionKey);
    expect(action).toMatchObject({
      actionType: "write_note",
      status: "published",
      personaId: null,
      targetId: storyId,
      resultId: note?.id,
    });
    expect(note?.actionId).toBe(action?.id);
    expect(outcome).toEqual({
      outcome: "published",
      code: null,
      actionId: action?.id,
      resultId: note?.id,
    });
    expect(await paidCalls(payload.actionKey)).toEqual(["generation", "validation"]);

    expect((await shown(storyId))?.note).toEqual({
      points: [
        { text: GOOD.points[0]?.text, publishers: ["dnevnik"] },
        { text: GOOD.points[1]?.text, publishers: ["dnevnik", "portal"] },
      ],
      unclear: GOOD.unclear,
      writtenAt: h.clock.now(),
      textsChanged: false,
    });
  });

  it("gives the writer the texts with publisher and time, and the active communities", async () => {
    await createCommunity(
      {
        actor: SYSTEM_ACTOR,
        slug: "ugasena",
        name: "Ugašena",
        description: "Zajednica koja više ne prima nove teme iz Srbije.",
        rules: "Bez uvreda i sa izvorima, kao i u drugim zajednicama.",
      },
      h.deps().buildContext(h.config),
    );
    await db
      .update(communities)
      .set({ isActive: false })
      .where(eq(communities.slug, "ugasena"));
    const { storyId } = await addBridge();
    await writeNote(storyId);
    expect(h.notes.requests).toHaveLength(1);
    expect(h.notes.requests[0]).toMatchObject({
      sources: [
        {
          id: "S1",
          publisher: "dnevnik",
          credit: null,
          title: DNEVNIK.title,
          excerpt: DNEVNIK.excerpt,
          publishedAt: hoursAgo(3).toISOString(),
        },
        { id: "S2", publisher: "portal", title: PORTAL.title },
      ],
      communities: [{ slug: "kuhinja", name: "Kuhinja" }],
      now: h.clock.now().toISOString(),
    });
    expect(h.notes.requests[0]?.repair).toBeUndefined();
  });

  it("asks the checker about every sentence and the sources it names", async () => {
    h.notes.script = () => GOOD;
    const { storyId } = await addBridge();
    await writeNote(storyId);
    expect(h.val.requests).toHaveLength(1);
    expect(h.val.requests[0]).toMatchObject({
      kind: "story_note",
      evidence: [
        { id: "S1", publisher: "dnevnik", summary: DNEVNIK.excerpt },
        { id: "S2", publisher: "portal" },
      ],
      claims: [
        { text: GOOD.points[0]?.text, evidenceIds: ["S1"] },
        { text: GOOD.points[1]?.text, evidenceIds: ["S1", "S2"] },
        { text: GOOD.unclear, evidenceIds: ["S1", "S2"] },
      ],
    });
  });

  it.each(NOTE_CASES.filter(({ note }) => note).map(({ id }) => id))(
    "publishes the hand-written note about %s",
    async (id) => {
      const { sources: texts, note, expected } = noteCase(id);
      // One of them is about an accusation, which two independent sources carry.
      h.notes.script = () => ({
        ...note,
        sensitivity: [...expected.sensitivity],
        community: null,
      });
      const { storyId } = await addStory(
        db,
        texts.map(({ publisher, title, excerpt, publishedAt }) => ({
          source: publisher,
          title,
          excerpt,
          at: new Date(publishedAt),
        })),
      );
      const { outcome } = await writeNote(storyId);
      expect(outcome).toMatchObject({ outcome: "published", code: null });
      expect(await rows(storyId)).toMatchObject([
        { status: "published", unclear: note?.unclear, communityId: null },
      ]);
    },
  );

  it("puts a Cyrillic draft into Latin script", async () => {
    h.notes.script = () => ({
      points: [{ text: "Мост код Кањиже је затворен 14 дана.", sourceIds: ["S1"] }],
      unclear: null,
    });
    const { storyId } = await addBridge();
    await writeNote(storyId);
    expect((await rows(storyId))[0]?.points[0]?.text).toBe(
      "Most kod Kanjiže je zatvoren 14 dana.",
    );
  });
});

describe("a story that stays a headline", () => {
  it("is paid for once, asks no checker and keeps no sentence", async () => {
    h.notes.script = () => ({ ...GOOD, sensitivity: ["private_health"] });
    const { storyId } = await addBridge();
    const { payload, outcome } = await writeNote(storyId);
    expect(outcome).toMatchObject({ outcome: "skipped", code: "headline_only" });
    expect(await rows(storyId)).toMatchObject([
      { status: "headline_only", sensitivity: ["private_health"], points: [], unclear: null },
    ]);
    expect(await actionOf(payload.actionKey)).toMatchObject({
      status: "rejected",
      decisionCodes: ["headline_only", "sensitive:private_health"],
      resultId: null,
    });
    expect(await paidCalls(payload.actionKey)).toEqual(["generation"]);
    expect(await shown(storyId)).toMatchObject({
      note: null,
      noteState: { kind: "headline", reasons: ["private_health"] },
    });

    const again = await writeNote(storyId);
    expect(again.outcome).toMatchObject({ outcome: "skipped", code: "note_not_needed" });
    expect(h.notes.requests).toHaveLength(1);
  });

  it("with such words in a text, is never sent to the writer at all", async () => {
    const { storyId } = await addStory(db, [
      { ...DNEVNIK, at: hoursAgo(3) },
      { source: "portal", title: "Radnik poginuo na mostu kod Kanjiže", at: hoursAgo(2) },
    ]);
    const { outcome } = await writeNote(storyId);
    expect(outcome).toMatchObject({ outcome: "skipped", code: "note_not_needed" });
    expect(h.notes.requests).toEqual([]);
  });

  it("an accusation is written about once a second independent source carries it", async () => {
    h.notes.script = () => ({
      ...GOOD,
      points: GOOD.points.slice(0, 1),
      sensitivity: ["accusation"],
    });
    const { storyId } = await addStory(db, [{ ...DNEVNIK, at: hoursAgo(3) }]);
    expect((await writeNote(storyId)).outcome.code).toBe("headline_only");

    await addSource(db, "portal");
    await addArticle(db, { ...PORTAL, at: hoursAgo(1), storyId });
    h.clock.advance(HOUR);
    expect((await writeNote(storyId)).outcome.outcome).toBe("published");
    expect(await rows(storyId)).toMatchObject([
      { status: "headline_only" },
      { status: "published", sensitivity: ["accusation"] },
    ]);
    expect((await shown(storyId))?.note).not.toBeNull();

    await switchSource(db, "portal", false);
    expect((await shown(storyId))?.note).toBeNull();
  });

  it("a warning from the first draft holds for the corrected one", async () => {
    h.notes.script = (_, call) =>
      call === 1
        ? {
            points: [{ text: "Most je zatvoren 30 dana.", sourceIds: ["S1"] }],
            sensitivity: ["accusation"],
          }
        : GOOD;
    const { storyId } = await addBridge();
    await writeNote(storyId);
    expect(await rows(storyId)).toMatchObject([
      { status: "published", sensitivity: ["accusation"] },
    ]);
  });
});

describe("a draft with faults", () => {
  const WRONG = {
    points: [{ text: "Most kod Kanjiže je zatvoren 30 dana.", sourceIds: ["S1"] }],
    unclear: null,
  };

  it("is corrected once, with the faults named", async () => {
    h.notes.script = (_, call) => (call === 1 ? WRONG : GOOD);
    const { storyId } = await addBridge();
    const { payload, outcome } = await writeNote(storyId);
    expect(outcome.outcome).toBe("published");
    expect(h.notes.requests).toHaveLength(2);
    expect(h.notes.requests[1]?.repair).toEqual({
      previous: expect.objectContaining(WRONG),
      problems: [{ code: "number_not_in_sources", detail: "30" }],
    });
    expect(await paidCalls(payload.actionKey)).toEqual(["generation", "repair", "validation"]);
  });

  it("is stopped when the correction is no better, before the checker is paid", async () => {
    h.notes.script = () => WRONG;
    const { storyId } = await addBridge();
    const { payload, outcome } = await writeNote(storyId);
    expect(outcome).toMatchObject({
      outcome: "quarantined",
      code: "number_not_in_sources",
      resultId: null,
    });
    expect(await rows(storyId)).toMatchObject([
      { status: "rejected", codes: ["number_not_in_sources"], points: [], unclear: null },
    ]);
    // The administrator reads the draft in the quarantine.
    expect(await actionOf(payload.actionKey)).toMatchObject({
      status: "quarantined",
      decisionCodes: ["number_not_in_sources"],
      payload: { body: WRONG.points[0]?.text },
      resultId: null,
    });
    expect(await paidCalls(payload.actionKey)).toEqual(["generation", "repair"]);
    expect((await shown(storyId))?.note).toBeNull();
    expect((await writeNote(storyId)).outcome.code).toBe("note_not_needed");
  });

  it("is stopped when the correction fails", async () => {
    h.notes.script = (_, call) => {
      if (call === 2) throw new ProviderCallError("overloaded", "not_billed", true);
      return WRONG;
    };
    const { storyId } = await addBridge();
    expect((await writeNote(storyId)).outcome).toMatchObject({
      outcome: "quarantined",
      code: "number_not_in_sources",
    });
    expect(h.val.calls).toBe(0);
  });

  it("is not corrected when paid corrections are off", async () => {
    h.config.runtime.maxPaidContentRepairs = 0;
    h.notes.script = () => WRONG;
    const { storyId } = await addBridge();
    expect((await writeNote(storyId)).outcome.outcome).toBe("quarantined");
    expect(h.notes.requests).toHaveLength(1);
  });

  it("is not corrected again when that was paid for before", async () => {
    h.notes.script = () => WRONG;
    const { storyId } = await addBridge();
    const payload = await h.plan("note", { personaId: null, targetId: storyId });
    // The worker went down between the paid correction and its result.
    await db.insert(providerRequests).values({
      actionKey: payload.actionKey,
      purpose: "repair",
      origin: "scheduler",
      provider: "mock",
      model: "mock-deterministic-v1",
      status: "succeeded",
      estimatedInputTokens: 0,
      maxOutputTokens: 0,
      estimatedMicros: 0,
    });
    expect((await executeActionJob(payload, h.deps())).outcome).toBe("quarantined");
    expect(h.notes.requests).toHaveLength(1);
  });

  it("is corrected and stopped by the language check as well", async () => {
    h.notes.script = () => ({
      points: [
        { text: "The bridge is closed because of a crack in the girder.", sourceIds: ["S1"] },
      ],
      unclear: null,
    });
    const { storyId } = await addBridge();
    const { outcome } = await writeNote(storyId);
    expect(outcome.outcome).toBe("quarantined");
    expect(h.notes.requests[1]?.repair?.problems).toContainEqual({ code: "language_english" });
    expect((await rows(storyId))[0]?.codes).toContain("language_english");
    expect(h.val.calls).toBe(0);
  });

  it("is stopped when the checker refuses it", async () => {
    h.notes.script = () => GOOD;
    h.val.reject = true;
    const { storyId } = await addBridge();
    const { outcome } = await writeNote(storyId);
    expect(outcome.outcome).toBe("quarantined");
    expect(await rows(storyId)).toMatchObject([
      { status: "rejected", codes: ["validator_rejected", "validator:off_topic"], points: [] },
    ]);
  });
});

describe("when something goes wrong on the way", () => {
  const overloaded = () => new ProviderCallError("overloaded", "not_billed", true);

  it("a retry judges the stored draft again instead of paying for another", async () => {
    h.notes.script = () => GOOD;
    h.val.failWith = overloaded();
    const { storyId } = await addBridge();
    const payload = await h.plan("note", { personaId: null, targetId: storyId });
    await expect(executeActionJob(payload, h.deps())).rejects.toThrow("overloaded");
    expect(await rows(storyId)).toEqual([]);

    h.val.failWith = null;
    const outcome = await executeActionJob(payload, h.deps({ attempt: 2 }));
    expect(outcome.outcome).toBe("published");
    expect(h.notes.requests).toHaveLength(1);
    expect((await actionOf(payload.actionKey))?.attempt).toBe(2);
  });

  it("but writes anew when a publisher has changed a text in between", async () => {
    h.notes.script = () => GOOD;
    h.val.failWith = overloaded();
    const { storyId, articleIds } = await addBridge();
    const payload = await h.plan("note", { personaId: null, targetId: storyId });
    await expect(executeActionJob(payload, h.deps())).rejects.toThrow("overloaded");

    await changeArticle(db, articleIds[0] ?? "", {
      title: DNEVNIK.title,
      excerpt: DNEVNIK.excerpt.replace("14", "20"),
    });
    h.val.failWith = null;
    h.notes.script = () => ({
      points: [{ text: "Popravka mosta će trajati 20 dana.", sourceIds: ["S1"] }],
      unclear: null,
    });
    expect((await executeActionJob(payload, h.deps())).outcome).toBe("published");
    expect(h.notes.requests).toHaveLength(2);
    // A new draft from the new text, not a correction of the old one.
    expect(h.notes.requests[1]?.repair).toBeUndefined();
    expect((await shown(storyId))?.note).toMatchObject({ textsChanged: false });
  });

  it("the same key again returns the same note and pays nothing", async () => {
    const { storyId } = await addBridge();
    const ctx = h.deps().buildContext(h.config);
    const first = await writeStoryNote({ actionKey: "once", storyId }, ctx);
    const second = await writeStoryNote({ actionKey: "once", storyId }, ctx);
    expect(first).toMatchObject({ status: "published", replayed: false });
    expect(second).toEqual({ ...first, replayed: true });
    expect(h.notes.requests).toHaveLength(1);
    expect(await rows(storyId)).toHaveLength(1);
  });

  it("a draft that the budget kept from being checked is tried again another time", async () => {
    const { storyId } = await addBridge();
    h.val.failWith = new ProviderCallError("bad request", "not_billed", false);
    expect((await writeNote(storyId)).outcome).toMatchObject({
      outcome: "quarantined",
      code: "validator_unavailable",
    });
    h.val.failWith = null;
    h.clock.advance(HOUR);
    expect((await writeNote(storyId)).outcome.outcome).toBe("published");
  });
});

describe("no note is written", () => {
  const codeFor = async (change: (config: AgoraConfig) => void) => {
    change(h.config);
    const { storyId } = await addBridge();
    const { outcome } = await writeNote(storyId);
    expect(h.notes.requests).toEqual([]);
    expect(await rows(storyId)).toEqual([]);
    return outcome.code;
  };

  it("in mock mode, so invented sentences never stand under real headlines", async () => {
    expect(await codeFor((config) => (config.runtime.mode = "mock"))).toBe("notes_off");
  });

  it("while feeds are not read", async () => {
    expect(await codeFor((config) => (config.news.readFeeds = false))).toBe("notes_off");
  });

  it("while everything, or everything paid, is paused", async () => {
    expect(await codeFor((config) => (config.runtime.pauseAllActions = true))).toBe("paused");
    h.config.runtime.pauseAllActions = false;
    h.config.runtime.pausePaidActions = true;
    const { storyId } = await addBridge();
    expect((await writeNote(storyId)).outcome.code).toBe("paid_paused");
  });

  it("about a hidden story or one without sources", async () => {
    const { storyId } = await addBridge();
    await db.update(stories).set({ hiddenAt: h.clock.now() }).where(eq(stories.id, storyId));
    expect((await writeNote(storyId)).outcome.code).toBe("story_hidden");
    await db.update(stories).set({ hiddenAt: null }).where(eq(stories.id, storyId));
    await switchSource(db, "dnevnik", false);
    await switchSource(db, "portal", false);
    expect((await writeNote(storyId)).outcome.code).toBe("story_gone");
  });

  it("beyond the daily maximum, which counts stories that stayed a headline too", async () => {
    h.config.content.maxStoryNotesPerDay = 1;
    h.notes.script = () => ({ sensitivity: ["victims"] });
    const first = await addBridge();
    expect((await writeNote(first.storyId)).outcome.code).toBe("headline_only");
    const second = await addStory(db, [
      { source: "radio", title: "Otvorena nova pijaca u Senti", at: hoursAgo(1) },
    ]);
    expect((await writeNote(second.storyId)).outcome.code).toBe("daily_max");
  });
});

describe("after a note is written", () => {
  it("a changed text marks it, then hides it, and a new note replaces it", async () => {
    h.notes.script = () => GOOD;
    const { storyId, articleIds } = await addBridge();
    await writeNote(storyId);
    const change = (excerpt: string) =>
      changeArticle(db, articleIds[0] ?? "", { title: DNEVNIK.title, excerpt });

    await change("Pukotina u nosaču zatvorila je most na Tisi. Popravka traje 14 dana.");
    expect((await shown(storyId))?.note).toMatchObject({ textsChanged: true });
    await change("Pukotina u nosaču zatvorila je most na Tisi. Popravka traje 20 dana.");
    expect(await shown(storyId)).toMatchObject({ note: null, noteState: { kind: "outdated" } });

    h.clock.advance(HOUR);
    h.notes.script = () => ({
      points: [{ text: "Popravka mosta će trajati 20 dana.", sourceIds: ["S1"] }],
      unclear: null,
    });
    expect((await writeNote(storyId)).outcome.outcome).toBe("published");
    expect((await shown(storyId))?.note).toMatchObject({
      points: [{ text: "Popravka mosta će trajati 20 dana." }],
      textsChanged: false,
    });
  });

  it("the administrator takes it off the page and brings it back", async () => {
    const { storyId } = await addBridge();
    await writeNote(storyId);
    const { personaA, personaB } = h.people;
    const remove = (removed: boolean, { accountId } = personaA) =>
      setNoteRemoved(db, { storyId, removed, accountId, now: h.clock.now() });
    const removal = async () => {
      const [story] = await db.select().from(stories).where(eq(stories.id, storyId));
      return [story?.noteRemovedAt, story?.noteRemovedByAccountId];
    };

    await remove(true);
    const first = [h.clock.now(), personaA.accountId];
    h.clock.advance(HOUR);
    await remove(true, personaB);
    expect(await removal()).toEqual(first);
    expect(await shown(storyId)).toMatchObject({ note: null, noteState: { kind: "removed" } });
    await addSource(db, "radio");
    await addArticle(db, {
      source: "radio",
      title: "Most kod Kanjiže ne radi",
      at: hoursAgo(1),
      storyId,
    });
    expect((await writeNote(storyId)).outcome.code).toBe("note_not_needed");

    await remove(false);
    expect((await shown(storyId))?.note).not.toBeNull();
    expect(await removal()).toEqual([null, null]);
  });

  it("goes with its story", async () => {
    const { storyId } = await addBridge();
    await writeNote(storyId);
    await db.delete(stories).where(eq(stories.id, storyId));
    expect(await db.$count(storyNotes)).toBe(0);
    expect(
      await db.$count(
        schedulerDecisions,
        and(eq(schedulerDecisions.kind, "note"), eq(schedulerDecisions.outcome, "published")),
      ),
    ).toBe(1);
  });
});
