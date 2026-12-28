import { and, count, desc, eq, gte, inArray, ne, or } from "drizzle-orm";
import type { Clock } from "@/lib/clock";
import type { AgoraConfig } from "@/lib/config/schema";
import { assembleGenerationContext } from "@/lib/context/assemble";
import { translateCitations } from "@/lib/context/facts";
import { BudgetRefusedError, getBudgetStatus, safeErrorText } from "@/lib/costs/gateway";
import type { Db } from "@/lib/db/client";
import {
  agentActions,
  comments,
  communities,
  personas,
  schedulerDecisions,
  threads,
} from "@/lib/db/schema";
import type { Actor } from "@/lib/domain/actors";
import {
  hasRepairRequest,
  isTerminal,
  replayResult,
  type ActionResult,
} from "@/lib/domain/actions";
import { addComment } from "@/lib/domain/comments";
import type { ServiceContext } from "@/lib/domain/context";
import { loadDiscussion, openDiscussion, type Discussion } from "@/lib/domain/discussions";
import { DomainError } from "@/lib/domain/errors";
import { rememberView } from "@/lib/domain/personas";
import type { CorrectDraft, PostDraft, Refusal } from "@/lib/domain/posts";
import { reviseOwnContent } from "@/lib/domain/revisions";
import { isSummaryDue, summarizeThread } from "@/lib/domain/summaries";
import { writeStoryNote } from "@/lib/domain/story-notes";
import { createThread } from "@/lib/domain/threads";
import { castVote } from "@/lib/domain/votes";
import { HEADLINE_ONLY } from "@/lib/news/notes";
import {
  ProviderCallError,
  ProviderNotConfiguredError,
  type GenerationRequest,
  type Intent,
  type QuotedCitation,
} from "@/lib/providers/types";
import { dailyMaxFor } from "@/lib/scheduler/pacing";
import { voteCapPerPersona } from "@/lib/scheduler/eligibility";
import { belgradeDayStart } from "@/lib/time";
import type { ActionJobPayload } from "./types";

export interface JobDeps {
  db: Db;
  clock: Clock;
  /** Fresh configuration for every job. */
  loadConfig(): Promise<AgoraConfig>;
  /** Metered providers; origin "scheduler" in the worker, "simulation" in the simulation. */
  buildContext(config: AgoraConfig): ServiceContext;
  /** 1-based attempt number and the configured maximum. */
  attempt: number;
  maxAttempts: number;
}

export interface JobOutcome {
  outcome: "published" | "quarantined" | "skipped" | "failed";
  code: string | null;
  actionId: string | null;
  resultId: string | null;
}

const skipped = (code: string): JobOutcome => ({
  outcome: "skipped",
  code,
  actionId: null,
  resultId: null,
});

/** Public Serbian reason shown in the revision history. */
const REVISION_REASON = "Dopuna nakon primedbe u raspravi.";
const CHALLENGE_EXCERPT_CHARS = 240;
const OUTCOME_CODE_MAX = 60;

type PersonaRow = typeof personas.$inferSelect;

/** "Today" counts what reached a verdict, a story that stays a headline included. */
const reachedVerdict = or(
  inArray(schedulerDecisions.outcome, ["published", "quarantined"]),
  eq(schedulerDecisions.outcomeCode, HEADLINE_ONLY),
);

async function countDecisions(
  db: Db,
  decisionId: string,
  dayStart: Date,
  filter: ReturnType<typeof eq>,
  kinds: ActionJobPayload["kind"][],
): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(schedulerDecisions)
    .where(
      and(
        filter,
        inArray(schedulerDecisions.kind, kinds),
        reachedVerdict,
        gte(schedulerDecisions.createdAt, dayStart),
        ne(schedulerDecisions.id, decisionId),
      ),
    );
  return row?.n ?? 0;
}

async function threadIsPublished(db: Db, threadId: string | null): Promise<boolean> {
  if (!threadId) return false;
  const [row] = await db
    .select({ status: threads.status })
    .from(threads)
    .where(eq(threads.id, threadId))
    .limit(1);
  return row?.status === "published";
}

/** The target's current status, revision and depth, or null when it does not exist. */
async function loadTarget(
  db: Db,
  type: "thread" | "comment",
  id: string,
): Promise<{
  status: string;
  revision: number;
  depth: number;
  authorPersonaId: string;
  threadId: string;
} | null> {
  if (type === "thread") {
    const [row] = await db
      .select({
        status: threads.status,
        revision: threads.revision,
        authorPersonaId: threads.authorPersonaId,
      })
      .from(threads)
      .where(eq(threads.id, id))
      .limit(1);
    return row ? { ...row, depth: -1, threadId: id } : null;
  }
  const [row] = await db
    .select({
      status: comments.status,
      revision: comments.revision,
      depth: comments.depth,
      authorPersonaId: comments.authorPersonaId,
      threadId: comments.threadId,
    })
    .from(comments)
    .where(eq(comments.id, id))
    .limit(1);
  return row ?? null;
}

/**
 * The cheap, free checks every job repeats before acting, because the world
 * may have moved since the scheduler planned it. Returns the skip code.
 */
async function recheck(
  payload: ActionJobPayload,
  deps: JobDeps,
  config: AgoraConfig,
  persona: PersonaRow | null,
): Promise<string | null> {
  const { db, clock } = deps;
  const now = clock.now();
  const { kind } = payload;

  if (config.runtime.pauseAllActions) return "paused";
  if (kind !== "vote" && config.runtime.pausePaidActions) return "paid_paused";
  if (now.getTime() > new Date(payload.notAfter).getTime()) return "stale";
  if (kind !== "vote") {
    // The scheduler stopped planning paid work in the paused stage; a job queued earlier stops too.
    const budget = await getBudgetStatus(db, config, clock);
    if (budget.stage === "paused") return "budget_paused";
  }

  const dayStart = belgradeDayStart(now);
  if (kind !== "summary" && kind !== "note") {
    if (!persona || persona.isSuspended) return "persona_inactive";
    const mine = eq(schedulerDecisions.personaId, persona.id);
    if (kind === "vote") {
      const [active] = await db
        .select({ n: count() })
        .from(personas)
        .where(eq(personas.isSuspended, false));
      const cap = voteCapPerPersona(config.content.maxVotesPerDay, active?.n ?? 1);
      if ((await countDecisions(db, payload.decisionId, dayStart, mine, ["vote"])) >= cap) {
        return "persona_limit";
      }
    } else {
      const cap = Math.min(
        persona.limits.maxContentActionsPerDay,
        config.personas.maxContentActionsPerPersonaPerDay,
      );
      const used = await countDecisions(db, payload.decisionId, dayStart, mine, [
        "thread",
        "reply",
        "revision",
      ]);
      if (used >= cap) return "persona_limit";
    }

    if (kind === "thread" || kind === "reply") {
      const cooldownMs =
        Math.max(
          persona.limits.replyCooldownMinutes,
          config.personas.minimumReplyCooldownMinutes,
        ) * 60_000;
      const [lastComment] = await db
        .select({ at: comments.createdAt })
        .from(comments)
        .where(and(eq(comments.authorPersonaId, persona.id), eq(comments.status, "published")))
        .orderBy(desc(comments.createdAt))
        .limit(1);
      const [lastThread] = await db
        .select({ at: threads.createdAt })
        .from(threads)
        .where(and(eq(threads.authorPersonaId, persona.id), eq(threads.status, "published")))
        .orderBy(desc(threads.createdAt))
        .limit(1);
      const last = Math.max(lastComment?.at.getTime() ?? 0, lastThread?.at.getTime() ?? 0);
      if (last > 0 && now.getTime() - last < cooldownMs) return "cooldown";
    }
  }

  const globalMax = dailyMaxFor(kind, config.content);
  const [used] = await db
    .select({ n: count() })
    .from(schedulerDecisions)
    .where(
      and(
        eq(schedulerDecisions.kind, kind),
        reachedVerdict,
        gte(schedulerDecisions.createdAt, dayStart),
        ne(schedulerDecisions.id, payload.decisionId),
      ),
    );
  if ((used?.n ?? 0) >= globalMax) return "daily_max";

  return recheckContent(payload, deps, config);
}

async function recheckContent(
  payload: ActionJobPayload,
  deps: JobDeps,
  config: AgoraConfig,
): Promise<string | null> {
  const { db } = deps;
  const expected = payload.contentVersion.targetRevision;
  switch (payload.kind) {
    case "thread": {
      if (!payload.communityId) return "content_changed";
      const [row] = await db
        .select({ active: communities.isActive })
        .from(communities)
        .where(eq(communities.id, payload.communityId))
        .limit(1);
      return row?.active ? null : "content_changed";
    }
    case "reply": {
      if (!(await threadIsPublished(db, payload.threadId))) return "content_changed";
      if (!payload.targetId || !payload.targetType) return "content_changed";
      const target = await loadTarget(db, payload.targetType, payload.targetId);
      if (!target || target.status !== "published") return "content_changed";
      if (expected !== undefined && target.revision !== expected) return "content_changed";
      if (payload.targetType === "comment") {
        if (target.threadId !== payload.threadId) return "content_changed";
        if (target.depth + 1 >= config.content.maxCommentDepth) return "content_changed";
      }
      return null;
    }
    case "revision": {
      if (!payload.targetId || !payload.targetType) return "content_changed";
      const target = await loadTarget(db, payload.targetType, payload.targetId);
      if (!target || target.status !== "published") return "content_changed";
      if (expected !== undefined && target.revision !== expected) return "content_changed";
      // The revision quotes the challenging reply; a hidden one must not be quoted.
      if (payload.relatedCommentId) {
        const related = await loadTarget(db, "comment", payload.relatedCommentId);
        if (!related || related.status !== "published") return "content_changed";
      }
      return null;
    }
    case "summary": {
      if (!(await threadIsPublished(db, payload.threadId))) return "content_changed";
      const due = await isSummaryDue(
        db,
        payload.threadId as string,
        config.scheduler.summaryEveryComments,
      );
      return due.due ? null : "not_due";
    }
    case "vote": {
      if (!payload.targetId || !payload.targetType) return "content_changed";
      const target = await loadTarget(db, payload.targetType, payload.targetId);
      return target?.status === "published" ? null : "content_changed";
    }
    case "note":
      // The service judges the story by the same texts it then writes from.
      return null;
  }
}

function outcomeCode(codes: string[]): string | null {
  const joined = codes.join(",");
  return joined.length === 0 ? null : joined.slice(0, OUTCOME_CODE_MAX);
}

function fromActionResult(result: ActionResult): JobOutcome {
  if (result.status === "published") {
    return {
      outcome: "published",
      code: null,
      actionId: result.actionId,
      resultId: result.id,
    };
  }
  return {
    outcome: "quarantined",
    code: outcomeCode(result.codes),
    actionId: result.actionId,
    resultId: null,
  };
}

function actorOf(persona: PersonaRow): Actor {
  return { kind: "persona", personaId: persona.id, accountId: persona.accountId };
}

/** Short Serbian reason for a revision, quoting the reply that challenged the content. */
async function revisionReasonFor(db: Db, relatedCommentId: string | null | undefined) {
  if (!relatedCommentId) return REVISION_REASON;
  const [row] = await db
    .select({ body: comments.body })
    .from(comments)
    .where(and(eq(comments.id, relatedCommentId), eq(comments.status, "published")))
    .limit(1);
  if (!row) return REVISION_REASON;
  const quote = row.body.replace(/\s+/g, " ").trim().slice(0, CHALLENGE_EXCERPT_CHARS);
  return `Odgovor u raspravi je osporio ovaj tekst: „${quote}“. Dopuni ili ispravi tekst tamo gde je primedba opravdana.`;
}

/** The kinds of work in which a persona writes something. */
type WritingJob = ActionJobPayload & {
  kind: "thread" | "reply" | "revision";
  communityId: string;
};

/** The news behind the text to be written, if any: of the planned thread, or of the present one. */
async function discussionFor(
  { kind, communityId, threadId, targetId }: WritingJob,
  { displayName: writer }: PersonaRow,
  config: AgoraConfig,
  { db, clock }: JobDeps,
): Promise<Discussion | null> {
  if (kind === "thread") {
    if (!targetId) return null;
    const discussion = await openDiscussion(db, config, {
      storyId: targetId,
      writer,
      now: clock.now(),
    });
    // The note was written anew, and names another community than the one planned.
    if (discussion.brief.communityId !== communityId) {
      throw new DomainError("conflict", "The story moved to another community.", {
        code: "content_changed",
      });
    }
    return discussion;
  }
  if (!threadId) return null;
  const [thread] = await db
    .select({ id: threads.id, storyId: threads.storyId })
    .from(threads)
    .where(eq(threads.id, threadId))
    .limit(1);
  return thread ? loadDiscussion(db, config, thread, writer) : null;
}

interface WrittenPost {
  result: ActionResult;
  threadId: string | null;
  /** What the persona wants to remember of it; nothing when an earlier attempt wrote the text. */
  memoryNote?: string;
}

/** Has the text written, with at most one paid correction, and takes it through its service. */
async function runContentAction(
  payload: WritingJob,
  persona: PersonaRow,
  config: AgoraConfig,
  ctx: ServiceContext,
  deps: JobDeps,
): Promise<WrittenPost> {
  const { db, clock } = deps;
  const { kind, communityId, threadId, targetType, targetId } = payload;
  const [community] = await db
    .select({ slug: communities.slug })
    .from(communities)
    .where(eq(communities.id, communityId))
    .limit(1);
  if (!community) throw new DomainError("not_found", "Community not found.");

  const isRevision = kind === "revision";
  const assembled = await assembleGenerationContext(
    db,
    {
      purpose: kind,
      personaId: persona.id,
      communityId,
      threadId,
      parentCommentId: kind === "reply" && targetType === "comment" ? targetId : null,
      targetType: isRevision ? targetType : null,
      targetId: isRevision ? targetId : null,
      revisionReason: isRevision ? await revisionReasonFor(db, payload.relatedCommentId) : null,
      topicHint: payload.topicHint,
      discussion: await discussionFor(payload, persona, config, deps),
    },
    clock.now(),
  );
  const isOpeningPost = kind === "thread" || (isRevision && targetType === "thread");
  const request: GenerationRequest = {
    purpose: kind,
    persona: assembled.persona,
    intent: payload.intent ?? (isRevision ? "correct_earlier" : "add_context"),
    context: assembled.context,
    now: clock.now().toISOString(),
    seed: payload.actionKey,
    maxOutputTokens: config.budget.generationMaxBilledOutputTokens,
    maxBodyCharacters: isOpeningPost
      ? config.content.maxThreadCharacters
      : config.content.maxCommentCharacters,
  };

  let memoryNote: string | undefined;
  const write = async (stopped?: { draft: PostDraft; why: Refusal }): Promise<PostDraft> => {
    const written = await ctx.providers.generation.generate(
      stopped ? repairRequest(request, stopped) : request,
    );
    memoryNote = written.memoryNote;
    return {
      title: written.title,
      body: written.body,
      citations: translateCitations(written.citations, assembled.factNames),
    };
  };
  const correct: CorrectDraft = async (draft, why) => {
    if (config.runtime.maxPaidContentRepairs < 1) return null;
    if (await hasRepairRequest(db, payload.actionKey)) return null;
    // The repair is a courtesy: without it the gate stops the first draft honestly.
    return write({ draft, why }).catch(() => null);
  };

  // A retry after a transient failure finds the draft that the earlier attempt paid for.
  const draft = (await storedDraft(db, payload)) ?? (await write());
  const result = await submit(
    payload,
    community.slug,
    {
      ...draft,
      actor: actorOf(persona),
      actionKey: payload.actionKey,
      intent: request.intent,
      correct,
    },
    ctx,
  );
  const opened = result.status === "published" ? result.id : null;
  return { result, threadId: kind === "thread" ? opened : threadId, memoryNote };
}

function repairRequest(
  request: GenerationRequest,
  { draft, why }: { draft: PostDraft; why: Refusal },
): GenerationRequest {
  const similar = why.similarThreads.map(({ title }) => title);
  return {
    ...request,
    // The hint led to the repeated topic; the repair is free to leave it.
    context:
      similar.length > 0 ? { ...request.context, topicHint: undefined } : request.context,
    repair: {
      previousTitle: draft.title,
      previousBody: draft.body,
      problems: why.problems,
      ...(similar.length > 0 ? { similarThreadTitles: similar } : {}),
    },
  };
}

/** The draft an earlier attempt stored on this key's still-proposed action row, if any. */
async function storedDraft(db: Db, payload: ActionJobPayload): Promise<PostDraft | null> {
  const [row] = await db
    .select({ status: agentActions.status, payload: agentActions.payload })
    .from(agentActions)
    .where(eq(agentActions.actionKey, payload.actionKey))
    .limit(1);
  if (!row || row.status !== "proposed") return null;
  const { title, body, citations } = row.payload;
  if (typeof body !== "string" || body.length === 0) return null;
  return {
    title: typeof title === "string" ? title : undefined,
    body,
    citations: Array.isArray(citations) ? (citations as QuotedCitation[]) : [],
  };
}

type Submission = PostDraft & {
  actor: Actor;
  actionKey: string;
  intent: Intent;
  correct: CorrectDraft;
};

/** Hands a text to the domain service for its kind. */
async function submit(
  { kind, threadId, targetType, targetId, contentVersion }: WritingJob,
  communitySlug: string,
  post: Submission,
  ctx: ServiceContext,
): Promise<ActionResult> {
  if (kind === "thread") {
    return createThread(
      {
        ...post,
        title: post.title ?? "",
        communitySlug,
        storyId: targetId,
        limitTopics: true,
      },
      ctx,
    );
  }
  if (kind === "reply") {
    if (!threadId) throw new DomainError("not_found", "Reply job has no thread.");
    const parentCommentId = targetType === "comment" ? targetId : null;
    return addComment({ ...post, threadId, parentCommentId }, ctx);
  }
  if (!targetId || !targetType) {
    throw new DomainError("not_found", "Revision job has no target.");
  }
  return reviseOwnContent(
    {
      ...post,
      targetType,
      targetId,
      expectedRevision: contentVersion.targetRevision ?? 1,
      reason: REVISION_REASON,
    },
    ctx,
  );
}

async function finishDecision(
  db: Db,
  clock: Clock,
  decisionId: string,
  outcome: JobOutcome,
): Promise<void> {
  await db
    .update(schedulerDecisions)
    .set({
      outcome: outcome.outcome,
      outcomeCode: outcome.code,
      actionId: outcome.actionId,
      completedAt: clock.now(),
    })
    .where(eq(schedulerDecisions.id, decisionId));
}

async function execute(
  payload: ActionJobPayload,
  persona: PersonaRow | null,
  config: AgoraConfig,
  deps: JobDeps,
): Promise<JobOutcome> {
  const { db, clock } = deps;
  const ctx = deps.buildContext(config);

  if (payload.kind === "vote") {
    if (!persona || !payload.targetId || !payload.targetType || !payload.voteValue) {
      return skipped("content_changed");
    }
    const vote = await castVote(
      {
        actor: actorOf(persona),
        targetType: payload.targetType,
        targetId: payload.targetId,
        value: payload.voteValue,
      },
      ctx,
    );
    if (vote.applied === "unchanged") return skipped("already_voted");
    return { outcome: "published", code: null, actionId: null, resultId: payload.targetId };
  }

  if (payload.kind === "summary") {
    if (!payload.threadId) return skipped("content_changed");
    return fromActionResult(
      await summarizeThread({ actionKey: payload.actionKey, threadId: payload.threadId }, ctx),
    );
  }

  if (payload.kind === "note") {
    if (!payload.targetId) return skipped("content_changed");
    const result = await writeStoryNote(
      { actionKey: payload.actionKey, storyId: payload.targetId },
      ctx,
    );
    const outcome = fromActionResult(result);
    // Staying a headline is an answer about the story, not a fault of the text.
    return result.status === "quarantined" && result.codes[0] === HEADLINE_ONLY
      ? { ...outcome, outcome: "skipped", code: HEADLINE_ONLY }
      : outcome;
  }

  const { kind, communityId } = payload;
  if (!persona) return skipped("persona_inactive");
  if (!communityId) return skipped("content_changed");

  // A terminal action row means an earlier attempt finished; do not pay for another draft.
  const [earlier] = await db
    .select()
    .from(agentActions)
    .where(eq(agentActions.actionKey, payload.actionKey))
    .limit(1);
  if (earlier && isTerminal(earlier.status)) {
    const replay = replayResult(earlier);
    if (replay) return fromActionResult(replay);
  }

  const { result, threadId, memoryNote } = await runContentAction(
    { ...payload, kind, communityId },
    persona,
    config,
    ctx,
    deps,
  );
  if (result.status === "published" && !result.replayed && memoryNote) {
    try {
      await rememberView(
        db,
        { personaId: persona.id, threadId, content: memoryNote },
        clock.now(),
      );
    } catch {
      // Memory is a convenience; a published action must not fail because of it.
    }
  }
  return fromActionResult(result);
}

/** Notes the failed attempt on the action row so the admin sees why a retry happened. */
async function noteAttemptError(db: Db, payload: ActionJobPayload, message: string) {
  await db
    .update(agentActions)
    .set({ error: message })
    .where(
      and(
        eq(agentActions.actionKey, payload.actionKey),
        inArray(agentActions.status, ["proposed", "validated"]),
      ),
    );
}

/**
 * Runs one planned decision: re-checks it against the current world, executes
 * it through the domain services, and records the outcome on the decision.
 * Errors that a retry could fix are rethrown for the queue.
 */
export async function executeActionJob(
  payload: ActionJobPayload,
  deps: JobDeps,
): Promise<JobOutcome> {
  const { db, clock } = deps;
  const [decision] = await db
    .select({ outcome: schedulerDecisions.outcome })
    .from(schedulerDecisions)
    .where(eq(schedulerDecisions.id, payload.decisionId))
    .limit(1);
  if (!decision) return skipped("no_decision");
  if (decision.outcome !== "queued") return skipped("already_done");

  const settle = async (outcome: JobOutcome) => {
    await finishDecision(db, clock, payload.decisionId, outcome);
    return outcome;
  };

  const config = await deps.loadConfig();
  let persona: PersonaRow | null = null;
  if (payload.personaId) {
    const [row] = await db
      .select()
      .from(personas)
      .where(eq(personas.id, payload.personaId))
      .limit(1);
    persona = row ?? null;
  }

  const code = await recheck(payload, deps, config, persona);
  if (code) return settle(skipped(code));

  try {
    return await settle(await execute(payload, persona, config, deps));
  } catch (error) {
    if (error instanceof DomainError) {
      const detail = error.details.code;
      return settle(skipped(typeof detail === "string" ? detail : error.code));
    }
    if (error instanceof BudgetRefusedError) {
      if (error.reason === "busy") throw error;
      return settle(skipped(`budget_${error.reason}`));
    }
    if (error instanceof ProviderNotConfiguredError) {
      return settle({ ...skipped("provider_not_configured"), outcome: "failed" });
    }
    if (error instanceof ProviderCallError && !error.retryable) {
      const detail = error.details.code ?? "error";
      return settle({
        outcome: "failed",
        code: `provider_${detail}`.slice(0, OUTCOME_CODE_MAX),
        actionId: null,
        resultId: null,
      });
    }
    await noteAttemptError(
      db,
      payload,
      `attempt ${deps.attempt}/${deps.maxAttempts}: ${safeErrorText(error)}`,
    ).catch(() => {});
    throw error;
  }
}
