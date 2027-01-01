import { describe, expect, it } from "vitest";
import { STANDARD_PRESET } from "@/lib/config/presets";
import type { AgoraConfig } from "@/lib/config/schema";
import { belgradeHour } from "@/lib/time";
import { SeededRandom } from "@/lib/random";
import {
  finalizeIntent,
  noteCandidates,
  replyCandidates,
  revisionCandidates,
  summaryCandidates,
  threadCandidates,
  voteCandidates,
  voteValueFor,
  type Candidate,
} from "@/lib/scheduler/candidates";
import {
  globalReason,
  isWithinActiveHours,
  pairChainLength,
  personaReason,
  replyReason,
  revisionReason,
  threadReason,
  voteCapPerPersona,
  voteReason,
} from "@/lib/scheduler/eligibility";
import {
  applyTickCap,
  burstLimit,
  dayWeightSum,
  drawSlots,
  emptyCounts,
  expectedSlots,
  hourlyExpected,
  hourWeight,
  planSlots,
  type SlotPlanInput,
} from "@/lib/scheduler/pacing";
import type { SnapshotStory, StoryTopic } from "@/lib/scheduler/news";
import { chooseAmong, scoreCandidates, scoreFeatures } from "@/lib/scheduler/scoring";
import {
  applyPick,
  usageOf,
  type PersonaInfo,
  type SchedulerSnapshot,
  type SnapshotComment,
  type SnapshotThread,
} from "@/lib/scheduler/snapshot";
import { IDLE_SCORE, WEIGHTS } from "@/lib/scheduler/weights";

const config = (): AgoraConfig => structuredClone(STANDARD_PRESET);
const NOW = new Date("2026-09-10T08:00:00Z"); // 10:00 in Belgrade (CEST)

function persona(id: string, over: Partial<PersonaInfo> = {}): PersonaInfo {
  return {
    id,
    displayName: id,
    interests: ["kuhinja", "zimnica"],
    limits: {
      maxContentActionsPerDay: 12,
      replyCooldownMinutes: 10,
      activeHours: { from: 7, to: 23 },
    },
    isSuspended: false,
    affinity: new Map([["c1", 4]]),
    ...over,
  };
}

function thread(id: string, over: Partial<SnapshotThread> = {}): SnapshotThread {
  return {
    id,
    communityId: "c1",
    title: "Naslov",
    authorPersonaId: "author",
    commentCount: 3,
    createdAt: new Date(NOW.getTime() - 5 * 3_600_000),
    lastActivityAt: new Date(NOW.getTime() - 3_600_000),
    revision: 1,
    score: 0,
    isQuestion: false,
    hasFreshEvidence: false,
    commentsLast24h: 3,
    summaryCovers: 0,
    story: "none",
    ...over,
  };
}

function comment(
  id: string,
  authorPersonaId: string,
  over: Partial<SnapshotComment> = {},
): SnapshotComment {
  return {
    id,
    threadId: "t1",
    parentCommentId: null,
    authorPersonaId,
    depth: 0,
    createdAt: new Date(NOW.getTime() - 2 * 3_600_000),
    updatedAt: new Date(NOW.getTime() - 2 * 3_600_000),
    replyCount: 0,
    revision: 1,
    score: 0,
    isQuestion: false,
    intent: null,
    ...over,
  };
}

function snapshot(over: Partial<SchedulerSnapshot> = {}): SchedulerSnapshot {
  const personas = over.personas ?? [persona("A"), persona("B")];
  const threads = over.threads ?? [thread("t1")];
  const comments = over.comments ?? [];
  return {
    now: NOW,
    hour: belgradeHour(NOW),
    dayStart: new Date("2026-09-09T22:00:00Z"),
    personas,
    activePersonaCount: personas.filter((p) => !p.isSuspended).length,
    communities: new Map([
      ["c1", { id: "c1", slug: "kuhinja", isActive: true, newestThreadAt: null }],
    ]),
    threads,
    threadsById: new Map(threads.map((t) => [t.id, t])),
    comments,
    commentsById: new Map(comments.map((c) => [c.id, c])),
    storiesWithoutNote: [],
    storyTopics: [],
    discussedTopics: [],
    recentThreads: new Map(),
    usedToday: emptyCounts(),
    plannedLastHour: emptyCounts(),
    usage: new Map(),
    threadContributions: new Map(),
    personaThreadComments: new Map(),
    pairLast: new Map(),
    communityActivity: new Map(),
    communityActivityTotal: 0,
    votedTargets: new Set(),
    queuedReplyTargets: new Set(),
    queuedRevisionTargets: new Set(),
    queuedSummaryThreads: new Set(),
    queuedNoteStories: new Set(),
    queuedThreadStories: new Set(),
    failuresToday: new Map(),
    repliesToday: new Map(),
    newsThreadsToday: 0,
    sizes: {},
    ...over,
  };
}

describe("pacing", () => {
  const cfg = config();

  it("gives night hours 15 % of a day hour and day hours full weight", () => {
    expect(hourWeight(2, cfg.scheduler)).toBeCloseTo(0.15);
    expect(hourWeight(23, cfg.scheduler)).toBeCloseTo(0.15);
    expect(hourWeight(7, cfg.scheduler)).toBe(1);
    expect(hourWeight(22, cfg.scheduler)).toBe(1);
    expect(dayWeightSum(cfg.scheduler)).toBeCloseTo(16 + 8 * 0.15);
  });

  it("spreads the daily maximum so that a day's hours add up to it", () => {
    let total = 0;
    for (let h = 0; h < 24; h += 1) total += hourlyExpected(120, h, cfg.scheduler);
    expect(total).toBeCloseTo(120);
    // One 60 s tick is a sixtieth of the hour; a night tick expects 15 % of a day tick.
    const day = expectedSlots(120, 12, cfg.scheduler, 60);
    const night = expectedSlots(120, 3, cfg.scheduler, 60);
    expect(night / day).toBeCloseTo(0.15);
    expect(day).toBeCloseTo(120 / dayWeightSum(cfg.scheduler) / 60);
  });

  it("draws floor(expected) plus one with probability frac, deterministically per seed", () => {
    const a = Array.from({ length: 20 }, (_, i) => drawSlots(2.4, new SeededRandom(`s${i}`)));
    const b = Array.from({ length: 20 }, (_, i) => drawSlots(2.4, new SeededRandom(`s${i}`)));
    expect(a).toEqual(b);
    expect(a.every((n) => n === 2 || n === 3)).toBe(true);
    expect(a).toContain(2);
    expect(a).toContain(3);
    const mean =
      Array.from({ length: 4000 }, (_, i) => drawSlots(0.3, new SeededRandom(`m${i}`))).reduce(
        (x, y) => x + y,
        0,
      ) / 4000;
    expect(mean).toBeGreaterThan(0.25);
    expect(mean).toBeLessThan(0.35);
  });

  const baseInput = () => ({
    hour: 12,
    scheduler: cfg.scheduler,
    content: { ...cfg.content, maxNewCommentsPerDay: 5000, maxVotesPerDay: 5000 },
    periodSec: 60,
    usedToday: emptyCounts(),
    plannedLastHour: emptyCounts(),
    dueSummaries: 0,
    dueNotes: 0,
    urgentNotes: 0,
    maxActionsPerTick: 10,
    seed: "x",
  });

  it("never plans more than what is left of the day", () => {
    const input = baseInput();
    input.usedToday.reply = 4999;
    // Seeds for which the unconstrained draw would be >= 2.
    for (let i = 0; i < 50; i += 1) {
      expect(planSlots({ ...input, seed: `seed${i}` }).reply.drawn).toBeLessThanOrEqual(1);
    }
    input.usedToday.reply = 5000;
    expect(planSlots(input).reply.drawn).toBe(0);
  });

  it("applies the burst guard against the last hour", () => {
    const hourly = hourlyExpected(5000, 12, cfg.scheduler);
    expect(burstLimit(hourly, 0)).toBe(Math.ceil(2 * hourly + 1));
    expect(burstLimit(hourly, 10_000)).toBe(0);
    const input = baseInput();
    input.plannedLastHour.reply = Math.ceil(2 * hourly + 1);
    expect(planSlots(input).reply.drawn).toBe(0);
  });

  it("drops votes first, then revisions, threads, replies, notes and summaries last", () => {
    const all = { thread: 1, reply: 2, revision: 1, summary: 1, vote: 3, note: 1 };
    const none = emptyCounts();
    expect(applyTickCap(all, 1)).toEqual({ ...none, summary: 1 });
    expect(applyTickCap(all, 2)).toEqual({ ...none, summary: 1, note: 1 });
    expect(applyTickCap(all, 4)).toEqual({ ...none, summary: 1, note: 1, reply: 2 });
    expect(applyTickCap(all, 6)).toEqual({ ...all, vote: 0 });
    expect(applyTickCap(all, 20)).toEqual(all);
  });

  it("plans at most one summary per tick, inside the daily summary maximum", () => {
    const input = baseInput();
    input.dueSummaries = 4;
    expect(planSlots(input).summary.drawn).toBe(1);
    input.usedToday.summary = cfg.content.maxSummariesPerDay;
    expect(planSlots(input).summary.drawn).toBe(0);
  });

  it("spreads notes over the day, but only while a story waits for one", () => {
    const input = baseInput();
    const drawn = (dueNotes: number, usedToday = 0) => {
      const used = { ...emptyCounts(), note: usedToday };
      const seeds = Array.from({ length: 60 * 24 }, (_, minute) => `minute${minute}`);
      return seeds
        .map((seed) => planSlots({ ...input, dueNotes, usedToday: used, seed }).note.drawn)
        .reduce((sum, slots) => sum + slots, 0);
    };
    const { maxStoryNotesPerDay } = cfg.content;
    // A whole day at the pace of noon, which is a little faster than the day as a whole.
    expect(drawn(5)).toBeGreaterThan(maxStoryNotesPerDay * 0.7);
    expect(drawn(5)).toBeLessThan(maxStoryNotesPerDay * 2);
    expect(drawn(0)).toBe(0);
    expect(drawn(5, maxStoryNotesPerDay)).toBe(0);
    expect(planSlots(input).note.expected).toBe(0);
  });

  it("gives an urgent note its slot at once, inside the limits of the hour and the day", () => {
    // Room for everything, so the cap per tick does not trim a vote in exchange.
    const input = { ...baseInput(), maxActionsPerTick: 100, dueNotes: 3 };
    const plan = (over: Partial<SlotPlanInput>) =>
      Array.from({ length: 50 }, (_, i) => planSlots({ ...input, ...over, seed: `seed${i}` }));
    const slots = (over: Partial<SlotPlanInput>) =>
      new Set(plan({ urgentNotes: 1, ...over }).map(({ note }) => note.drawn));
    const { maxStoryNotesPerDay } = cfg.content;
    const hourly = hourlyExpected(maxStoryNotesPerDay, input.hour, input.scheduler);
    expect(slots({})).toEqual(new Set([1]));
    expect(slots({ usedToday: { ...emptyCounts(), note: maxStoryNotesPerDay } })).toEqual(
      new Set([0]),
    );
    expect(
      slots({ plannedLastHour: { ...emptyCounts(), note: burstLimit(hourly, 0) } }),
    ).toEqual(new Set([0]));

    const others = (over: Partial<SlotPlanInput>) =>
      plan(over).map(({ note: _note, ...rest }) => rest);
    expect(others({ urgentNotes: 2 })).toEqual(others({ urgentNotes: 0 }));
  });

  it("a waiting story does not change the draws of the other kinds", () => {
    // Room for everything, so the cap per tick does not trim a vote in exchange.
    const input = { ...baseInput(), maxActionsPerTick: 100 };
    for (let i = 0; i < 50; i += 1) {
      const { note: _without, ...others } = planSlots({ ...input, seed: `seed${i}` });
      const { note: _with, ...same } = planSlots({ ...input, seed: `seed${i}`, dueNotes: 3 });
      expect(same).toEqual(others);
    }
  });

  it("is identical for identical inputs and ignores any notion of missed time", () => {
    const input = baseInput();
    expect(planSlots(input)).toEqual(planSlots({ ...input }));
  });
});

describe("eligibility", () => {
  const cfg = config();

  it("handles active hours with and without wrapping", () => {
    expect(isWithinActiveHours(10, 7, 23)).toBe(true);
    expect(isWithinActiveHours(7, 7, 23)).toBe(true);
    expect(isWithinActiveHours(23, 7, 23)).toBe(false);
    expect(isWithinActiveHours(3, 7, 23)).toBe(false);
    expect(isWithinActiveHours(23, 20, 4)).toBe(true);
    expect(isWithinActiveHours(2, 20, 4)).toBe(true);
    expect(isWithinActiveHours(4, 20, 4)).toBe(false);
    expect(isWithinActiveHours(12, 20, 4)).toBe(false);
  });

  it("counts the alternating pair chain (limit 4 blocks, limit 5 allows)", () => {
    // A -> B -> A -> B, B newest.
    const c1 = comment("c1", "A");
    const c2 = comment("c2", "B", { parentCommentId: "c1", depth: 1 });
    const c3 = comment("c3", "A", { parentCommentId: "c2", depth: 2 });
    const c4 = comment("c4", "B", { parentCommentId: "c3", depth: 3 });
    const all = new Map([c1, c2, c3, c4].map((c) => [c.id, c]));
    expect(pairChainLength(c4, "A", (id) => all.get(id))).toBe(4);
    // C replying to B's newest comment: chain B, (A is not C) stops after 1.
    expect(pairChainLength(c4, "C", (id) => all.get(id))).toBe(1);

    const run = (max: number) => {
      const cf = config();
      cf.personas.maxConsecutivePairReplies = max;
      const s = snapshot({
        comments: [c4, c3, c2, c1],
        threads: [thread("t1")],
        personas: [persona("A"), persona("B")],
      });
      const a = s.personas[0]!;
      return replyReason(s, cf, a, { type: "comment", thread: s.threads[0]!, comment: c4 });
    };
    expect(run(4)).toBe("pair_chain");
    expect(run(5)).toBeNull();
  });

  it("reports why a persona is out", () => {
    const s = snapshot();
    const p = persona("A");
    expect(personaReason(s, cfg, p, "reply")).toBeNull();
    expect(personaReason(s, cfg, persona("A", { isSuspended: true }), "reply")).toBe(
      "persona_suspended",
    );
    expect(
      personaReason(
        s,
        cfg,
        persona("A", { limits: { ...p.limits, activeHours: { from: 12, to: 20 } } }),
        "reply",
      ),
    ).toBe("outside_active_hours");

    usageOf(s, "A").contentToday = 12;
    expect(personaReason(s, cfg, p, "reply")).toBe("persona_daily_cap");
    expect(personaReason(s, cfg, p, "vote")).toBeNull();

    // The lower of the persona's own cap and the global per-persona cap wins.
    const low = config();
    low.personas.maxContentActionsPerPersonaPerDay = 2;
    usageOf(s, "A").contentToday = 2;
    expect(personaReason(s, low, p, "thread")).toBe("persona_daily_cap");
  });

  it("enforces the larger of the persona and the global reply cooldown", () => {
    const s = snapshot();
    const p = persona("A"); // own cooldown 10 min
    const cf = config();
    cf.personas.minimumReplyCooldownMinutes = 20;
    usageOf(s, "A").lastContentAt = new Date(NOW.getTime() - 15 * 60_000);
    expect(personaReason(s, cf, p, "reply")).toBe("cooldown");
    expect(personaReason(s, cf, p, "revision")).toBeNull(); // revisions have no cooldown
    usageOf(s, "A").lastContentAt = new Date(NOW.getTime() - 21 * 60_000);
    expect(personaReason(s, cf, p, "reply")).toBeNull();
  });

  it("limits votes per persona to twice the even share of the daily maximum", () => {
    expect(voteCapPerPersona(300, 16)).toBe(38);
    const s = snapshot();
    usageOf(s, "A").votesToday = voteCapPerPersona(cfg.content.maxVotesPerDay, 2);
    expect(personaReason(s, cfg, persona("A"), "vote")).toBe("persona_vote_cap");
  });

  it("stops at the global daily maximum of a kind", () => {
    const s = snapshot();
    s.usedToday.thread = cfg.content.maxNewThreadsPerDay;
    expect(globalReason(s, cfg, "thread")).toBe("global_daily_cap");
    expect(globalReason(s, cfg, "reply")).toBeNull();
  });

  it("filters reply targets: membership, own comment, depth, pair cooldown, contributions", () => {
    const own = comment("own", "A");
    const other = comment("other", "B", { depth: cfg.content.maxCommentDepth - 1 });
    const fresh = comment("fresh", "B");
    const s = snapshot({ comments: [own, other, fresh] });
    const a = s.personas[0]!;
    const t = s.threads[0]!;
    const target = (c: SnapshotComment) => ({
      type: "comment" as const,
      thread: t,
      comment: c,
    });

    expect(
      replyReason(s, cfg, persona("Z", { affinity: new Map() }), { type: "thread", thread: t }),
    ).toBe("not_member");
    expect(replyReason(s, cfg, a, target(own))).toBe("own_comment");
    expect(replyReason(s, cfg, a, target(other))).toBe("depth_limit");
    expect(replyReason(s, cfg, a, target(fresh))).toBeNull();

    s.pairLast.set("A:B", new Date(NOW.getTime() - 10 * 60_000));
    expect(replyReason(s, cfg, a, target(fresh))).toBe("pair_cooldown");
    s.pairLast.set("A:B", new Date(NOW.getTime() - 31 * 60_000));
    expect(replyReason(s, cfg, a, target(fresh))).toBeNull();

    s.threadContributions.set("A:t1", cfg.scheduler.maxThreadContributionsPerPersonaPerDay);
    expect(replyReason(s, cfg, a, target(fresh))).toBe("thread_contribution_cap");
    expect(replyReason(s, cfg, a, { type: "thread", thread: t })).toBe(
      "thread_contribution_cap",
    );

    s.threadContributions.clear();
    s.queuedReplyTargets.add("fresh");
    expect(replyReason(s, cfg, a, target(fresh))).toBe("reply_in_flight");
  });

  it("lets a thread rest for the day when no fewer replies were stopped than published", () => {
    const s = snapshot();
    const reason = (published: number, stopped: number) => {
      s.repliesToday.set("t1", { published, stopped });
      return replyReason(s, cfg, s.personas[0]!, { type: "thread", thread: s.threads[0]! });
    };
    expect(reason(0, 2)).toBeNull();
    expect(reason(0, 3)).toBe("replies_stopped_today");
    expect(reason(3, 3)).toBe("replies_stopped_today");
    expect(reason(4, 3)).toBeNull();
    s.threads[0]!.story = "moved_on";
    expect(reason(0, 3)).toBeNull();
  });

  it("filters thread, revision and vote candidates", () => {
    const s = snapshot();
    const low = persona("L", { affinity: new Map([["c1", 1]]) });
    expect(threadReason(s, low, "c1")).toBe("low_affinity");
    expect(threadReason(s, persona("A"), "c1")).toBeNull();
    expect(threadReason(s, persona("A"), "other")).toBe("not_member");

    const mine = comment("m", "A", { revision: 1 });
    expect(revisionReason(s, persona("A"), mine)).toBeNull();
    expect(revisionReason(s, persona("B"), mine)).toBe("not_author");
    expect(revisionReason(s, persona("A"), comment("m3", "A", { revision: 3 }))).toBe(
      "revision_limit",
    );
    s.queuedRevisionTargets.add("m");
    expect(revisionReason(s, persona("A"), mine)).toBe("revision_in_flight");
    s.queuedRevisionTargets.clear();
    s.failuresToday.set("revision:m", 1);
    expect(revisionReason(s, persona("A"), mine)).toBeNull();
    s.failuresToday.set("revision:m", 2);
    expect(revisionReason(s, persona("A"), mine)).toBe("revision_failed_today");

    const target = { id: "x", authorPersonaId: "B", communityId: "c1" };
    expect(voteReason(s, persona("A"), target)).toBeNull();
    expect(voteReason(s, persona("B"), target)).toBe("own_content");
    s.votedTargets.add("A:x");
    expect(voteReason(s, persona("A"), target)).toBe("already_voted");
    expect(voteReason(s, low, { ...target, id: "y" })).toBe("low_affinity");
  });
});

describe("scoring", () => {
  const flags = { affinity: 4, freshEvidence: false, answersOpenQuestion: true };

  it("records every feature and the breakdown sums to the total", () => {
    const values = {
      unansweredQuestion: 1,
      freshEvidence: 0,
      personaRelevance: 0.8,
      topicDiversity: -0.25,
      threadSaturation: -0.15,
      threadRecency: 0.9,
      personaThreadShare: -0.1,
    };
    const b = scoreFeatures("reply", values, "normal", flags);
    expect(b.features.map((f) => f.key)).toEqual(Object.keys(WEIGHTS.reply));
    const sum = b.base + b.features.reduce((acc, f) => acc + f.contribution, 0);
    expect(b.total).toBeCloseTo(sum);
    for (const f of b.features) expect(f.contribution).toBeCloseTo(f.weight * f.value);
    expect(b.features[0]?.label).toBe("Neodgovoreno pitanje");
  });

  it("multiplies by the stage factor and floors the sum at zero", () => {
    const values = { unansweredQuestion: 0, personaRelevance: 0.2, threadRecency: 0.1 };
    const normal = scoreFeatures("reply", values, "normal", {
      ...flags,
      answersOpenQuestion: false,
    });
    const reduced = scoreFeatures("reply", values, "reduced", {
      ...flags,
      answersOpenQuestion: false,
    });
    expect(reduced.stageFactor).toBe(0.6);
    expect(reduced.total).toBeCloseTo(normal.total * 0.6);
    const hostile = scoreFeatures(
      "reply",
      { topicDiversity: -1, threadSaturation: -1, personaThreadShare: -1 },
      "normal",
      flags,
    );
    expect(hostile.total).toBe(0);
  });

  const candidate = (
    key: string,
    values: Record<string, number>,
    over: Partial<Candidate> = {},
  ): Candidate => ({
    kind: "reply",
    personaId: "A",
    communityId: "c1",
    threadId: "t1",
    targetId: key,
    targetType: "comment",
    values,
    flags,
    voteValue: null,
    relatedCommentId: null,
    unanswered: false,
    topLevel: false,
    tellsNews: false,
    challengeIntent: null,
    contentVersion: {},
    sortKey: key,
    ...over,
  });

  it("removes candidates the stage factor zeroes", () => {
    const cands = [
      candidate(
        "a",
        { personaRelevance: 1 },
        { flags: { ...flags, answersOpenQuestion: false } },
      ),
    ];
    expect(scoreCandidates(cands, "normal")).toHaveLength(1);
    expect(scoreCandidates(cands, "minimal")).toHaveLength(0); // not an open question
    expect(scoreCandidates(cands, "paused")).toHaveLength(0);
  });

  it("ranks by score, then by key, and the same inputs choose the same candidate", () => {
    const ranked = scoreCandidates(
      [
        candidate("b", { personaRelevance: 1 }),
        candidate("a", { personaRelevance: 1 }),
        candidate("c", {}),
      ],
      "normal",
    );
    expect(ranked.map((c) => c.sortKey)).toEqual(["a", "b", "c"]);
    const pick = (seed: string) =>
      chooseAmong(ranked, new SeededRandom(seed)).chosen?.sortKey ?? "idle";
    expect(pick("seed-1")).toBe(pick("seed-1"));
  });

  it("lets idle win sometimes, with probabilities that sum to one", () => {
    const ranked = scoreCandidates([candidate("a", {})], "normal"); // score = base = 1
    const outcomes = Array.from({ length: 400 }, (_, i) =>
      chooseAmong(ranked, new SeededRandom(`i${i}`)),
    );
    const idle = outcomes.filter((o) => o.chosen === null);
    expect(idle.length).toBeGreaterThan(100);
    expect(idle.length).toBeLessThan(300);
    const first = outcomes.find((o) => o.chosen)!;
    expect(first.probability).toBeCloseTo(1 / (1 + IDLE_SCORE));
    expect(idle[0]?.probability).toBeCloseTo(IDLE_SCORE / (1 + IDLE_SCORE));
    expect(chooseAmong([], new SeededRandom("e")).chosen).toBeNull();
  });
});

describe("candidates", () => {
  const cfg = config();

  it("spreads opinion deterministically: -1 only on targets already scoring 3 or more", () => {
    for (let i = 0; i < 30; i += 1) expect(voteValueFor(`p${i}`, "t", 2)).toBe(1);
    const values = Array.from({ length: 400 }, (_, i) => voteValueFor(`p${i}`, "t", 5));
    const negative = values.filter((v) => v === -1).length;
    expect(negative).toBeGreaterThan(30);
    expect(negative).toBeLessThan(90);
    expect(voteValueFor("p1", "t", 5)).toBe(voteValueFor("p1", "t", 5));
  });

  it("flags unanswered questions and honours the budget in reply candidates", () => {
    const q = comment("q", "B", { isQuestion: true });
    const s = snapshot({ comments: [q], threads: [thread("t1")] });
    const out = replyCandidates(s, cfg).filter(
      (c) => c.personaId === "A" && c.targetId === "q",
    );
    expect(out).toHaveLength(1);
    expect(out[0]?.unanswered).toBe(true);
    expect(out[0]?.values.unansweredQuestion).toBe(1);
    expect(out[0]?.flags.answersOpenQuestion).toBe(true);
    // Answered questions are no longer unanswered.
    q.replyCount = 1;
    const again = replyCandidates(s, cfg).find(
      (c) => c.personaId === "A" && c.targetId === "q",
    );
    expect(again?.unanswered).toBe(false);
  });

  it("picks intents from the plan, seeded", () => {
    const base = { unanswered: false, topLevel: false } as Candidate;
    expect(
      finalizeIntent(
        { ...base, kind: "reply", unanswered: true } as Candidate,
        null,
        new SeededRandom("x"),
      ).intent,
    ).toBe("answer_question");
    const seen = new Set<string>();
    for (let i = 0; i < 100; i += 1) {
      seen.add(
        finalizeIntent({ ...base, kind: "reply" } as Candidate, null, new SeededRandom(`r${i}`))
          .intent ?? "",
      );
    }
    expect([...seen].sort()).toEqual(["add_context", "alternative_interpretation", "disagree"]);
    const top = finalizeIntent(
      { ...base, kind: "reply", topLevel: true } as Candidate,
      null,
      new SeededRandom("t"),
    );
    expect(["ask_question", "add_context"]).toContain(top.intent);
    const thr = finalizeIntent(
      { ...base, kind: "thread" } as Candidate,
      persona("A"),
      new SeededRandom("th"),
    );
    expect(["introduce_topic", "ask_question"]).toContain(thr.intent);
    expect(["kuhinja", "zimnica"]).toContain(thr.topicHint);
    expect(
      finalizeIntent({ ...base, kind: "vote" } as Candidate, null, new SeededRandom("v"))
        .intent,
    ).toBeNull();
    expect(
      finalizeIntent({ ...base, kind: "summary" } as Candidate, null, new SeededRandom("v"))
        .intent,
    ).toBe("summarize");
  });

  it("does not hint at an interest that a recent thread title already names", () => {
    const candidate = { kind: "thread", unanswered: false, topLevel: false } as Candidate;
    const hints = (titles: string[]) =>
      new Set(
        Array.from(
          { length: 40 },
          (_, i) =>
            finalizeIntent(candidate, persona("A"), new SeededRandom(`h${i}`), {
              recentTitles: titles,
            }).topicHint,
        ),
      );
    expect(hints([])).toEqual(new Set(["kuhinja", "zimnica"]));
    expect(hints(["Зимницу правите сами или купујете?"])).toEqual(new Set(["kuhinja"]));
    expect(hints(["Zimnica u gradu", "Srpska kuhinja van kuće"])).toEqual(new Set([null]));
  });

  it("has a debate live from disagreement and start from the persona's own cause", () => {
    const plans = (over: Partial<Candidate>, recentTitles: string[] = []) => {
      const candidate = { kind: "reply", unanswered: false, topLevel: true, ...over };
      const all = Array.from({ length: 200 }, (_, i) =>
        finalizeIntent(candidate as Candidate, persona("A"), new SeededRandom(`d${i}`), {
          recentTitles,
          isDebate: true,
        }),
      );
      return Map.groupBy(all, ({ intent, topicHint }) => `${intent} ${topicHint ?? ""}`.trim());
    };
    const replies = plans({});
    expect([...replies.keys()].toSorted()).toEqual(["add_context", "ask_question", "disagree"]);
    expect(replies.get("disagree")!.length).toBeGreaterThan(100);
    // Somebody who asked gets an answer, and news is told, in a debate as well.
    expect([...plans({ unanswered: true }).keys()]).toEqual(["answer_question"]);
    expect([...plans({ tellsNews: true }).keys()]).toEqual(["add_context"]);
    // The last interest is the political one.
    const thread = { kind: "thread" as const, targetId: null };
    expect([...plans(thread).keys()]).toEqual(["introduce_topic zimnica"]);
    expect([...plans(thread, ["Zimnica u gradu"]).keys()]).toEqual(["introduce_topic"]);
    expect([...plans({ ...thread, targetId: "story" }).keys()]).toEqual(["introduce_topic"]);
  });

  it("updates the snapshot after a pick so later slots honour the limits", () => {
    const q = comment("q", "B", { isQuestion: true });
    const s = snapshot({ comments: [q] });
    applyPick(s, {
      kind: "reply",
      personaId: "A",
      communityId: "c1",
      threadId: "t1",
      targetId: "q",
      targetType: "comment",
    });
    expect(usageOf(s, "A").contentToday).toBe(1);
    expect(usageOf(s, "A").lastContentAt).toEqual(NOW);
    expect(s.threadContributions.get("A:t1")).toBe(1);
    expect(s.usedToday.reply).toBe(1);
    expect(s.pairLast.get("A:B")).toEqual(NOW);
    expect(s.communityActivityTotal).toBe(1);
    expect(q.replyCount).toBe(1);
    // The same persona is now in cooldown, and the comment is spoken for.
    expect(personaReason(s, cfg, s.personas[0]!, "reply")).toBe("cooldown");
    expect(
      replyReason(s, cfg, s.personas[1]!, {
        type: "comment",
        thread: s.threads[0]!,
        comment: q,
      }),
    ).toBe("reply_in_flight");
    expect(
      replyReason(s, cfg, persona("C"), { type: "comment", thread: s.threads[0]!, comment: q }),
    ).toBe("reply_in_flight");
  });
});

describe("notes about news stories", () => {
  const cfg = config();
  const story = (id: string, over: Partial<SnapshotStory> = {}): SnapshotStory => ({
    id,
    firstPublishedAt: new Date(NOW.getTime() - 3_600_000),
    independentSources: 1,
    isOnHomePage: false,
    isDiscussed: false,
    concernsDiscussion: false,
    isUrgent: false,
    ...over,
  });
  const next = (snap: SchedulerSnapshot) =>
    noteCandidates(snap, cfg).map(({ targetId }) => targetId);

  it("offers only the next story in line, without a persona", () => {
    const snap = snapshot({ storiesWithoutNote: [story("first"), story("second")] });
    expect(noteCandidates(snap, cfg)).toMatchObject([
      { kind: "note", targetId: "first", targetType: null, personaId: null, communityId: null },
    ]);
    expect(noteCandidates(snapshot(), cfg)).toEqual([]);
  });

  it("passes over a story whose note is being written or has failed twice today", () => {
    const snap = snapshot({
      storiesWithoutNote: [story("first"), story("second"), story("third")],
      failuresToday: new Map([
        ["note:first", 2],
        ["note:second", 1],
        // Another kind of work about the same story.
        ["thread:second", 2],
      ]),
    });
    expect(next(snap)).toEqual(["second"]);
    applyPick(snap, {
      kind: "note",
      personaId: null,
      communityId: null,
      threadId: null,
      targetId: "second",
      targetType: null,
    });
    expect(snap.usedToday.note).toBe(1);
    expect(next(snap)).toEqual(["third"]);
  });

  it("keeps one note in six for what concerns a discussion", () => {
    const quiet = story("quiet");
    const near = story("near a discussion", { concernsDiscussion: true });
    const waiting = (note: number) =>
      next(
        snapshot({
          storiesWithoutNote: [quiet, near],
          usedToday: { ...emptyCounts(), note },
        }),
      );
    expect(cfg.content.maxStoryNotesPerDay).toBe(24);
    expect(waiting(19)).toEqual(["quiet"]);
    expect(waiting(20)).toEqual(["near a discussion"]);
    expect(waiting(23)).toEqual(["near a discussion"]);
    // Where there are few, none is kept, or no story would ever get one.
    cfg.content.maxStoryNotesPerDay = 1;
    expect(waiting(0)).toEqual(["quiet"]);
    cfg.content.maxStoryNotesPerDay = 24;
  });

  it("stops at the daily maximum", () => {
    const usedToday = { ...emptyCounts(), note: cfg.content.maxStoryNotesPerDay };
    expect(next(snapshot({ storiesWithoutNote: [story("first")], usedToday }))).toEqual([]);
  });

  it("a story on the home page is written about more surely than another", () => {
    const score = (one: SnapshotStory, stage: "normal" | "reduced" | "minimal" | "paused") => {
      const snap = snapshot({ storiesWithoutNote: [one] });
      return scoreCandidates(noteCandidates(snap, cfg), stage)[0]?.score ?? 0;
    };
    const plain = score(story("plain"), "normal");
    expect(score(story("shown", { isOnHomePage: true }), "normal")).toBeCloseTo(
      plain + WEIGHTS.note.onHomePage,
    );
    expect(score(story("carried by three", { independentSources: 3 }), "normal")).toBeCloseTo(
      plain + WEIGHTS.note.independentSources,
    );
    expect(score(story("being discussed", { isDiscussed: true }), "normal")).toBeCloseTo(
      plain + WEIGHTS.note.isDiscussed,
    );
    // Less money means fewer posts first; notes stop only when nearly nothing is left.
    expect(score(story("plain"), "reduced")).toBeCloseTo(plain);
    expect(score(story("plain"), "minimal")).toBe(0);
    expect(score(story("plain"), "paused")).toBe(0);
  });
});

describe("threads about news stories", () => {
  const cfg = config();
  const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000);
  const topic = (storyId: string, over: Partial<StoryTopic> = {}): StoryTopic => ({
    storyId,
    communityId: "c1",
    isPartyPolitical: false,
    firstPublishedAt: hoursAgo(0),
    independentSources: 1,
    text: { title: "Zatvoren most kod Kanjiže", body: "Popravka mosta traje 14 dana." },
    ...over,
  });
  /** Who could open a thread, and about which story; null stands for an interest. */
  const offered = (over: Partial<SchedulerSnapshot>, config = cfg) =>
    threadCandidates(snapshot(over), config).map(({ personaId, communityId, targetId }) => [
      personaId,
      communityId,
      targetId,
    ]);
  const stories = (over: Partial<SchedulerSnapshot>, config = cfg) => [
    ...new Set(offered(over, config).flatMap(([, , storyId]) => storyId ?? [])),
  ];

  it("are open to the members of the community where the note puts the story", () => {
    const personas = [
      persona("A"),
      persona("B", { affinity: new Map([["c2", 5]]) }),
      persona("C", { affinity: new Map([["c1", 1]]) }),
    ];
    expect(offered({ personas, storyTopics: [topic("bridge")] })).toEqual([
      ["A", "c1", null],
      ["A", "c1", "bridge"],
      ["B", "c2", null],
    ]);
  });

  it("get no hint at an interest: the story is the topic", () => {
    const [own, news] = threadCandidates(snapshot({ storyTopics: [topic("bridge")] }), cfg);
    const hintOf = (candidate: Candidate | undefined) =>
      candidate && finalizeIntent(candidate, persona("A"), new SeededRandom("s")).topicHint;
    expect(hintOf(own)).toMatch(/kuhinja|zimnica/);
    expect(hintOf(news)).toBeNull();
  });

  it("one story gets one attempt at a time, and two failed ones a day", () => {
    const storyTopics = [topic("first"), topic("second"), topic("third")];
    expect(stories({ storyTopics, queuedThreadStories: new Set(["first"]) })).toEqual([
      "second",
      "third",
    ]);
    const failuresToday = new Map([
      ["thread:first", 1],
      ["thread:second", 2],
      ["note:third", 2],
    ]);
    expect(stories({ storyTopics, failuresToday })).toEqual(["first", "third"]);
  });

  it("take turns with the personas' own topics", () => {
    const snap = snapshot({ storyTopics: [topic("first"), topic("second")] });
    const about = () => threadCandidates(snap, cfg).map(({ targetId }) => targetId);
    const open = (targetId: string | null) =>
      applyPick(snap, {
        kind: "thread",
        personaId: "Z",
        communityId: "c1",
        threadId: null,
        targetId,
        targetType: null,
      });
    expect(about()).toContain("first");
    open("first");
    expect(new Set(about())).toEqual(new Set([null]));
    open(null);
    expect(new Set(about())).toEqual(new Set([null, "second"]));
    open("second");
    expect(new Set(about())).toEqual(new Set([null]));
  });

  it("leave party politics at a third of a community's threads while the personas are neutral", () => {
    const storyTopics = [topic("election", { isPartyPolitical: true }), topic("bridge")];
    const { personas } = cfg;
    const after = (total: number, partyPolitical: number, takePoliticalSides = false) =>
      stories(
        { storyTopics, recentThreads: new Map([["c1", { total, partyPolitical }]]) },
        { ...cfg, personas: { ...personas, takePoliticalSides } },
      );
    expect(after(0, 0)).toEqual(["bridge"]);
    expect(after(1, 0)).toEqual(["bridge"]);
    expect(after(2, 0)).toEqual(["election", "bridge"]);
    expect(after(4, 1)).toEqual(["bridge"]);
    expect(after(5, 1)).toEqual(["election", "bridge"]);
    // Personas with a side have no such limit.
    expect(after(4, 4, true)).toEqual(["election", "bridge"]);
  });

  it("prefer what is new, confirmed and not discussed yet", () => {
    const score = (one: Partial<StoryTopic>, over: Partial<SchedulerSnapshot> = {}) => {
      const snap = snapshot({
        personas: [persona("A")],
        storyTopics: [topic("x", one)],
        ...over,
      });
      return scoreCandidates(threadCandidates(snap, cfg), "normal").find(
        ({ targetId }) => targetId,
      )?.score;
    };
    const interest =
      scoreCandidates(threadCandidates(snapshot(), cfg), "normal")[0]?.score ?? 0;
    const { storyRecency, independentSources, coveredEvent } = WEIGHTS.thread;
    expect(score({})).toBeCloseTo(interest + storyRecency);
    expect(score({ firstPublishedAt: hoursAgo(12) })).toBeCloseTo(
      interest + storyRecency / Math.E,
    );
    expect(score({ independentSources: 5 })).toBeCloseTo(
      interest + storyRecency + independentSources,
    );
    const discussedTopics = [{ title: "Kanjiža: most zatvoren dve nedelje", body: "" }];
    expect(score({}, { discussedTopics })).toBeCloseTo(interest + storyRecency - coveredEvent);
  });

  it("are still opened when little money is left, unlike those about interests", () => {
    const snap = snapshot({ storyTopics: [topic("bridge")] });
    const targets = scoreCandidates(threadCandidates(snap, cfg), "minimal").map(
      ({ targetId }) => targetId,
    );
    expect(new Set(targets)).toEqual(new Set(["bridge"]));
  });

  it("nobody writes in them while the forum may not discuss the story, but votes go on", () => {
    const challenged = comment("mine", "A");
    const challenge = comment("answer", "B", {
      parentCommentId: "mine",
      intent: "correct_earlier",
      createdAt: hoursAgo(1),
    });
    const planned = (story: SnapshotThread["story"]) => {
      const snap = snapshot({
        threads: [thread("t1", { story, commentCount: 30 })],
        comments: [challenge, challenged],
      });
      return [replyCandidates, revisionCandidates, summaryCandidates, voteCandidates].map(
        (build) => build(snap, cfg).length > 0,
      );
    };
    expect(planned("open")).toEqual([true, true, true, true]);
    expect(planned("closed")).toEqual([false, false, false, true]);
  });

  it("news in the story brings a reply to the opening post that adds it", () => {
    const comments = [comment("c1", "B", { isQuestion: true })];
    const replies = (story: SnapshotThread["story"]) => {
      const threads = [thread("t1", { story })];
      const snap = snapshot({ personas: [persona("A")], threads, comments });
      return scoreCandidates(replyCandidates(snap, cfg), "normal");
    };
    const [before] = replies("open").filter(({ topLevel }) => topLevel);
    const [after] = replies("moved_on").filter(({ topLevel }) => topLevel);
    expect(after?.score).toBeCloseTo((before?.score ?? 0) + WEIGHTS.reply.laterDevelopment);
    const intents = Array.from(
      { length: 20 },
      (_, i) => after && finalizeIntent(after, null, new SeededRandom(`i${i}`)).intent,
    );
    expect(new Set(intents)).toEqual(new Set(["add_context"]));
    // Whoever answers somebody else's comment is not sent to tell the news.
    expect(replies("moved_on").filter(({ tellsNews }) => tellsNews)).toHaveLength(1);
  });
});
