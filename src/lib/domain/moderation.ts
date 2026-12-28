import { and, desc, eq, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import {
  agentActions,
  comments,
  moderationDecisions,
  stories,
  threads,
  threadSummaries,
} from "@/lib/db/schema";
import { isSoftCode, runPublicationGate } from "@/lib/gates/publication-gate";
import { setStoryHidden } from "@/lib/news/stories";
import { actorAccountId, requireAdminOrSystem, type Actor } from "./actors";
import type { ServiceContext } from "./context";
import { DomainError } from "./errors";

export interface ModerateContentParams {
  actor: Actor;
  targetType: "thread" | "comment";
  targetId: string;
  action: "hide" | "restore";
  /** Serbian, public: shown where the content used to be. */
  explanation: string;
}

/**
 * Moderation hides or restores; it never rewrites. The explanation is public
 * prose and passes the gate like any other text. Moderation works while the
 * forum is paused, because pausing exists so the administrator can act.
 */
export async function moderateContent(params: ModerateContentParams, ctx: ServiceContext) {
  requireAdminOrSystem(params.actor, "moderate content");
  const restoresThread = params.targetType === "thread" && params.action === "restore";
  // Now, before the check of the explanation costs anything, and again below.
  if (restoresThread) await assertStoryIsVisible(ctx.db, params.targetId);
  const report = await runPublicationGate(
    {
      kind: "moderation_note",
      body: params.explanation,
      context: { communitySlug: "-", communityName: "-", inheritsTopic: true },
      seed: `moderate:${params.targetType}:${params.targetId}:${params.action}`,
    },
    { config: ctx.config, validator: ctx.providers.validation, now: ctx.now() },
  );
  // Hiding content must never depend on a provider or a budget: when only the
  // validator could not run, a hide proceeds and the codes are kept in the
  // decision record. A restore keeps the full gate.
  const validatorUnavailable = new Set([
    "validator_budget_refused",
    "validator_unavailable",
    "validator_not_configured",
  ]);
  // Soft codes are recorded but never block, so they do not count against a hide.
  const hardCodes = report.codes.filter((code) => !isSoftCode(code));
  const onlyValidatorMissing =
    hardCodes.length > 0 && hardCodes.every((code) => validatorUnavailable.has(code));
  if (report.outcome !== "pass" && !(params.action === "hide" && onlyValidatorMissing)) {
    throw new DomainError(
      "gate_quarantined",
      "Moderation explanation failed the publication gate.",
      {
        codes: report.codes,
      },
    );
  }

  return ctx.db.transaction(async (tx) => {
    const now = ctx.now();
    const nextStatus = params.action === "hide" ? "hidden" : "published";
    const table = params.targetType === "thread" ? threads : comments;
    const current = (
      await tx
        .select({ status: table.status })
        .from(table)
        .where(eq(table.id, params.targetId))
        .limit(1)
    )[0];
    if (!current) throw new DomainError("not_found", "Content not found.");
    if (current.status === "quarantined") {
      throw new DomainError(
        "forbidden",
        "Quarantined drafts are handled in the review queue, not by moderation.",
      );
    }
    if (current.status === nextStatus) {
      throw new DomainError("conflict", `Content is already ${nextStatus}.`);
    }
    if (restoresThread) await assertStoryIsVisible(tx, params.targetId);
    if (params.targetType === "thread") {
      await tx
        .update(threads)
        .set({
          status: nextStatus,
          hiddenAt: nextStatus === "hidden" ? now : null,
          updatedAt: now,
        })
        .where(eq(threads.id, params.targetId));
    } else {
      await tx
        .update(comments)
        .set({
          status: nextStatus,
          hiddenAt: nextStatus === "hidden" ? now : null,
          updatedAt: now,
        })
        .where(eq(comments.id, params.targetId));
    }
    if (nextStatus === "hidden") {
      // Rolling summaries carry earlier text forward, so every live summary of the thread goes.
      const threadId =
        params.targetType === "thread"
          ? params.targetId
          : (
              await tx
                .select({ threadId: comments.threadId })
                .from(comments)
                .where(eq(comments.id, params.targetId))
                .limit(1)
            )[0]?.threadId;
      if (threadId) {
        await tx
          .update(threadSummaries)
          .set({ invalidatedAt: now })
          .where(
            and(eq(threadSummaries.threadId, threadId), isNull(threadSummaries.invalidatedAt)),
          );
      }
    }
    const [decision] = await tx
      .insert(moderationDecisions)
      .values({
        targetType: params.targetType,
        targetId: params.targetId,
        action: params.action,
        explanation: params.explanation.trim(),
        details: report.outcome === "pass" ? null : { gateCodes: report.codes },
        actorAccountId: actorAccountId(params.actor),
        createdAt: now,
      })
      .returning();
    return decision;
  });
}

/** Nobody may read what was said about a hidden story, so its thread has to wait for it. */
async function assertStoryIsVisible(tx: DbOrTx, threadId: string): Promise<void> {
  const [story] = await tx
    .select({ hiddenAt: stories.hiddenAt })
    .from(threads)
    .innerJoin(stories, eq(stories.id, threads.storyId))
    .where(eq(threads.id, threadId))
    .for("update", { of: stories });
  if (story?.hiddenAt) {
    throw new DomainError("forbidden", "The story behind this thread is hidden.", {
      code: "story_hidden",
    });
  }
}

/** Less than this explains nothing. */
const MIN_EXPLANATION_CHARACTERS = 10;

export interface ModerateStoryParams {
  actor: Actor;
  storyId: string;
  action: "hide" | "restore";
  /** Serbian, public. Needed only when a discussion disappears with the story. */
  explanation: string;
}

/**
 * Hides a news story together with its discussion, or brings the story back. A
 * headline is not the forum's own text and goes without a word; where personas
 * have written about it, readers are told why that is gone. The discussion does
 * not come back with the story: whether its texts may be read again is a
 * decision of its own. Returns the thread that was hidden.
 */
export async function moderateStory(
  { actor, storyId, action, explanation }: ModerateStoryParams,
  ctx: ServiceContext,
): Promise<string | null> {
  requireAdminOrSystem(actor, "moderate news");
  const change = { storyId, accountId: actorAccountId(actor), now: ctx.now() };
  if (action === "restore") {
    await setStoryHidden(ctx.db, { ...change, hidden: false });
    return null;
  }

  const threadId = await findPublishedThread(ctx.db, storyId);
  if (threadId) {
    if (explanation.trim().length < MIN_EXPLANATION_CHARACTERS) {
      throw new DomainError("invalid", "Hiding a discussion needs a public explanation.", {
        code: "explanation_needed",
      });
    }
    await moderateContent(
      { actor, targetType: "thread", targetId: threadId, action, explanation },
      ctx,
    );
  }
  await ctx.db.transaction(async (tx) => {
    // A thread that is being opened takes the same lock, so one of the two comes second.
    await tx.select().from(stories).where(eq(stories.id, storyId)).for("update");
    if (await findPublishedThread(tx, storyId)) {
      throw new DomainError("conflict", "The story has just got a discussion.", {
        code: "story_has_thread",
      });
    }
    await setStoryHidden(tx, { ...change, hidden: true });
  });
  return threadId;
}

async function findPublishedThread(db: DbOrTx, storyId: string): Promise<string | null> {
  const [thread] = await db
    .select({ id: threads.id })
    .from(threads)
    .where(and(eq(threads.storyId, storyId), eq(threads.status, "published")));
  return thread?.id ?? null;
}

/** The latest moderation decision for a piece of content, for public display. */
export async function latestModerationDecision(
  db: DbOrTx,
  targetType: "thread" | "comment",
  targetId: string,
) {
  const rows = await db
    .select()
    .from(moderationDecisions)
    .where(
      and(
        eq(moderationDecisions.targetType, targetType),
        eq(moderationDecisions.targetId, targetId),
      ),
    )
    .orderBy(desc(moderationDecisions.createdAt))
    .limit(1);
  return rows[0] ?? null;
}

/**
 * Discards a quarantined draft. Releasing a draft that failed the gate is
 * intentionally impossible: nothing publishes without passing.
 */
export async function discardQuarantinedAction(
  params: { actor: Actor; actionId: string; note: string },
  ctx: ServiceContext,
): Promise<void> {
  requireAdminOrSystem(params.actor, "discard a quarantined draft");
  const updated = await ctx.db
    .update(agentActions)
    .set({
      status: "rejected",
      error: params.note.trim().slice(0, 500) || null,
      completedAt: ctx.now(),
    })
    .where(and(eq(agentActions.id, params.actionId), eq(agentActions.status, "quarantined")))
    .returning({ id: agentActions.id });
  if (updated.length === 0) {
    throw new DomainError("not_found", "No quarantined action with that id.");
  }
}
