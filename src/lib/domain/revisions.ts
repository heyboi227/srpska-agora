import { and, asc, eq } from "drizzle-orm";
import { voiceOf } from "@/lib/context/persona";
import type { DbOrTx } from "@/lib/db/client";
import { comments, communities, contentRevisions, threads } from "@/lib/db/schema";
import type { QuotedCitation } from "@/lib/providers/types";
import {
  beginAction,
  finishAction,
  gateReportForStorage,
  isTerminal,
  lockAction,
  replayResult,
  type ActionResult,
} from "./actions";
import { requirePersona, type Actor } from "./actors";
import type { CorrectDraft, PostDraft } from "./compose-post";
import { assertNotPaused, type ServiceContext } from "./context";
import { loadDiscussion } from "./discussions";
import { DomainError } from "./errors";
import { rememberParticipation, requireActivePersona } from "./personas";
import { loadCitations, reviewPost, storeCitations } from "./posts";
import { excerpt, searchTextFor } from "./text";

export interface ReviseOwnContentParams {
  actor: Actor;
  actionKey: string;
  targetType: "thread" | "comment";
  targetId: string;
  /** The revision the author last saw; a stale value fails with "conflict". */
  expectedRevision: number;
  title?: string;
  body: string;
  /**
   * They replace the earlier ones, but a sentence that stays and names no source keeps its own.
   * When left out, all earlier ones stay and have to fit the new text.
   */
  citations?: QuotedCitation[];
  /** Serbian, public: shown in the revision history. */
  reason: string;
  correct?: CorrectDraft;
}

/**
 * Authors revise their own published contributions. The new text passes the
 * same gate as a first publication, the change is recorded as a new revision,
 * and optimistic concurrency stops a stale job from overwriting a newer fix.
 */
export async function reviseOwnContent(
  params: ReviseOwnContentParams,
  ctx: ServiceContext,
): Promise<ActionResult> {
  const actor = requirePersona(params.actor, "revise content");
  assertNotPaused(ctx.config);
  const persona = await requireActivePersona(ctx.db, actor.personaId);

  const target = await loadTargetForRevision(ctx.db, params.targetType, params.targetId);
  if (!target) throw new DomainError("not_found", "Content not found.");
  if (target.authorPersonaId !== persona.id) {
    throw new DomainError("forbidden", "Only the author may revise this content.");
  }
  if (target.status !== "published") {
    throw new DomainError("forbidden", "Only published content can be revised.", {
      status: target.status,
    });
  }
  if (target.revision !== params.expectedRevision) {
    throw new DomainError(
      "conflict",
      "Content changed since it was loaded; reload and retry.",
      {
        currentRevision: target.revision,
        expectedRevision: params.expectedRevision,
      },
    );
  }
  if (params.reason.trim().length === 0) {
    throw new DomainError("invalid", "A revision needs a public reason.");
  }

  const { targetType, targetId } = params;
  const isThread = targetType === "thread";
  const earlier = await loadCitations(ctx.db, { targetType, targetId });
  const written: PostDraft = {
    title: isThread ? params.title : undefined,
    body: params.body,
    citations: params.citations ?? earlier,
  };
  const { row: action } = await beginAction(ctx.db, {
    actionKey: params.actionKey,
    actionType: "revise",
    personaId: persona.id,
    actorAccountId: persona.accountId,
    communityId: target.communityId,
    threadId: target.threadId,
    targetId,
    intent: "correct_earlier",
    payload: {
      ...written,
      targetType,
      expectedRevision: params.expectedRevision,
      reason: params.reason,
    },
  });
  const replay = replayResult(action);
  if (replay) return replay;

  const discussion = await loadDiscussion(
    ctx.db,
    ctx.config,
    { id: target.threadId, storyId: target.storyId },
    persona,
  );
  const { draft, input, report } = await reviewPost(
    {
      action,
      kind: isThread ? "revision_thread" : "revision_comment",
      draft: written,
      earlier,
      notes: [params.reason],
      voice: voiceOf(persona),
      context: {
        communitySlug: target.communitySlug,
        communityName: target.communityName,
        inheritsTopic: !isThread || discussion !== null,
        threadTitle: target.threadTitle,
      },
      discussion,
      correct: params.correct,
    },
    ctx,
  );

  return ctx.db.transaction(async (tx) => {
    const now = ctx.now();
    const locked = await lockAction(tx, action.id);
    if (isTerminal(locked.status)) {
      const late = replayResult(locked);
      if (late) return late;
    }
    if (report.outcome !== "pass" || report.script === null) {
      await finishAction(
        tx,
        action.id,
        {
          status: "quarantined",
          decisionCodes: report.codes,
          gateReport: gateReportForStorage(report),
        },
        now,
      );
      return {
        status: "quarantined",
        actionId: action.id,
        codes: report.codes,
        replayed: false,
        report,
      };
    }

    const nextRevision = params.expectedRevision + 1;
    const body = draft.body.trim();
    let updatedCount = 0;
    let storedTitle: string | null = null;
    if (isThread) {
      const title = (draft.title ?? target.threadTitle).trim();
      storedTitle = title;
      const updated = await tx
        .update(threads)
        .set({
          title,
          body,
          script: report.script,
          revision: nextRevision,
          searchText: searchTextFor(title, body),
          updatedAt: now,
          lastActivityAt: now,
        })
        .where(
          and(eq(threads.id, params.targetId), eq(threads.revision, params.expectedRevision)),
        )
        .returning({ id: threads.id });
      updatedCount = updated.length;
    } else {
      const updated = await tx
        .update(comments)
        .set({
          body,
          script: report.script,
          revision: nextRevision,
          searchText: searchTextFor(body),
          updatedAt: now,
        })
        .where(
          and(eq(comments.id, params.targetId), eq(comments.revision, params.expectedRevision)),
        )
        .returning({ id: comments.id });
      updatedCount = updated.length;
    }
    if (updatedCount === 0) {
      throw new DomainError(
        "conflict",
        "Content changed during revision; nothing was written.",
        {
          expectedRevision: params.expectedRevision,
        },
      );
    }
    await tx.insert(contentRevisions).values({
      targetType: params.targetType,
      targetId: params.targetId,
      revision: nextRevision,
      title: storedTitle,
      body,
      editorKind: "persona",
      editedByAccountId: persona.accountId,
      reason: params.reason.trim(),
      createdAt: now,
    });
    await storeCitations(tx, { targetType, targetId }, input.claims ?? [], now);
    await rememberParticipation(
      tx,
      {
        personaId: persona.id,
        threadId: target.threadId,
        content: `Ispravka sopstvenog ${isThread ? "teksta teme" : "komentara"}: ${excerpt(params.reason, 80)}`,
      },
      now,
    );
    await finishAction(
      tx,
      action.id,
      {
        status: "published",
        decisionCodes: report.codes,
        gateReport: gateReportForStorage(report),
        resultId: params.targetId,
      },
      now,
    );
    return { status: "published", id: params.targetId, actionId: action.id, replayed: false };
  });
}

interface RevisionTarget {
  authorPersonaId: string;
  status: string;
  revision: number;
  threadId: string;
  threadTitle: string;
  storyId: string | null;
  communityId: string;
  communitySlug: string;
  communityName: string;
}

async function loadTargetForRevision(
  db: DbOrTx,
  targetType: "thread" | "comment",
  targetId: string,
): Promise<RevisionTarget | null> {
  if (targetType === "thread") {
    const rows = await db
      .select({
        authorPersonaId: threads.authorPersonaId,
        status: threads.status,
        revision: threads.revision,
        threadId: threads.id,
        threadTitle: threads.title,
        storyId: threads.storyId,
        communityId: communities.id,
        communitySlug: communities.slug,
        communityName: communities.name,
      })
      .from(threads)
      .innerJoin(communities, eq(communities.id, threads.communityId))
      .where(eq(threads.id, targetId))
      .limit(1);
    return rows[0] ?? null;
  }
  const rows = await db
    .select({
      authorPersonaId: comments.authorPersonaId,
      status: comments.status,
      revision: comments.revision,
      threadId: threads.id,
      threadTitle: threads.title,
      storyId: threads.storyId,
      communityId: communities.id,
      communitySlug: communities.slug,
      communityName: communities.name,
    })
    .from(comments)
    .innerJoin(threads, eq(threads.id, comments.threadId))
    .innerJoin(communities, eq(communities.id, threads.communityId))
    .where(eq(comments.id, targetId))
    .limit(1);
  return rows[0] ?? null;
}

export async function listRevisions(
  db: DbOrTx,
  targetType: "thread" | "comment",
  targetId: string,
) {
  return db
    .select()
    .from(contentRevisions)
    .where(
      and(eq(contentRevisions.targetType, targetType), eq(contentRevisions.targetId, targetId)),
    )
    .orderBy(asc(contentRevisions.revision));
}
