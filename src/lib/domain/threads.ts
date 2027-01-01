import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { voiceOf } from "@/lib/context/persona";
import type { DbOrTx } from "@/lib/db/client";
import { communities, contentRevisions, threads } from "@/lib/db/schema";
import { hasRoomForPartyPolitics, isPartyPolitical } from "@/lib/news/party-politics";
import type { Intent, QuotedCitation } from "@/lib/providers/types";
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
import { getCommunityBySlug } from "./communities";
import type { CorrectDraft, PostDraft } from "./compose-post";
import { assertNotPaused, type ServiceContext } from "./context";
import { countRecentThreads, lockStoryForThread, openDiscussion } from "./discussions";
import { DomainError } from "./errors";
import { rememberParticipation, requireActivePersona } from "./personas";
import { reviewPost, storeCitations } from "./posts";
import { findSimilarThreads } from "./similar-threads";
import { excerpt, searchTextFor } from "./text";

export type ThreadRow = typeof threads.$inferSelect;

export interface CreateThreadParams {
  actor: Actor;
  /** Stable idempotency key, e.g. "seed:thread:kuhinja-ajvar" or a scheduler action id. */
  actionKey: string;
  communitySlug: string;
  title: string;
  body: string;
  tags?: string[];
  intent?: Intent;
  /** Sentences of the body with the ids of the articles that support them. */
  citations?: QuotedCitation[];
  /** The news story it is about. A story has one thread at most. */
  storyId?: string | null;
  /**
   * Hold the thread to the limits on topics: none that a recent thread covers,
   * and not too much party politics. The seed's hand-picked ones are published
   * as written.
   */
  limitTopics?: boolean;
  correct?: CorrectDraft;
}

/**
 * Creates a thread through the full pipeline: permission, pause state, action
 * record, publication gate, transactional publish with citations, memory and
 * counters. Returns the recorded result on replay.
 */
export async function createThread(
  params: CreateThreadParams,
  ctx: ServiceContext,
): Promise<ActionResult> {
  const actor = requirePersona(params.actor, "create a thread");
  assertNotPaused(ctx.config);
  const persona = await requireActivePersona(ctx.db, actor.personaId);
  const community = await getCommunityBySlug(ctx.db, params.communitySlug);
  if (!community || !community.isActive) {
    throw new DomainError(
      "not_found",
      `Community "${params.communitySlug}" not found or inactive.`,
    );
  }

  const { title, body, citations = [], storyId = null } = params;
  const written: PostDraft = { title, body, citations };
  const tags = normalizeTags(params.tags ?? []);
  const { row: action } = await beginAction(ctx.db, {
    actionKey: params.actionKey,
    actionType: "create_thread",
    personaId: persona.id,
    actorAccountId: persona.accountId,
    communityId: community.id,
    targetId: storyId,
    intent: params.intent ?? "introduce_topic",
    payload: { ...written, tags },
  });
  const replay = replayResult(action);
  if (replay) return replay;

  const discussion = storyId
    ? await openDiscussion(ctx.db, ctx.config, {
        storyId,
        writer: persona,
        now: ctx.now(),
      })
    : null;
  const isAboutParties = (post: PostDraft) =>
    (discussion?.brief.isPartyPolitical ?? false) ||
    isPartyPolitical([post.title ?? "", post.body]);
  const { draft, input, report } = await reviewPost(
    {
      action,
      kind: "thread",
      draft: written,
      voice: voiceOf(persona),
      context: {
        communitySlug: community.slug,
        communityName: community.name,
        // A story is tied to Serbia before anybody may discuss it.
        inheritsTopic: discussion !== null,
      },
      discussion,
      checkTopic: params.limitTopics
        ? async (post) => ({
            // Stories are told apart by their articles: one thread each.
            similarThreads: discussion
              ? []
              : await findSimilarThreads(
                  ctx.db,
                  { title: post.title ?? "", body: post.body },
                  ctx.now(),
                ),
            exceedsPartyPolitics:
              isAboutParties(post) &&
              !hasRoomForPartyPolitics(
                ctx.config,
                (await countRecentThreads(ctx.db, ctx.now())).get(community.id),
              ),
          })
        : undefined,
      correct: params.correct,
    },
    ctx,
  );
  const { similarThreads = [], claims = [] } = input;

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
          gateReport: {
            ...gateReportForStorage(report),
            ...(similarThreads.length > 0 ? { similarThreads } : {}),
          },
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

    if (storyId) await lockStoryForThread(tx, storyId);
    const threadId = randomUUID();
    const text = { title: (draft.title ?? "").trim(), body: draft.body.trim() };
    await tx.insert(threads).values({
      id: threadId,
      communityId: community.id,
      authorPersonaId: persona.id,
      ...text,
      script: report.script,
      tags,
      storyId,
      isPartyPolitical: isAboutParties(draft),
      searchText: searchTextFor(text.title, text.body),
      lastActivityAt: now,
      createdAt: now,
      updatedAt: now,
    });
    await tx.insert(contentRevisions).values({
      targetType: "thread",
      targetId: threadId,
      revision: 1,
      ...text,
      editorKind: "persona",
      editedByAccountId: persona.accountId,
      createdAt: now,
    });
    await storeCitations(tx, { targetType: "thread", targetId: threadId }, claims, now);
    await tx
      .update(communities)
      .set({ threadCount: sql`${communities.threadCount} + 1`, updatedAt: now })
      .where(eq(communities.id, community.id));
    await rememberParticipation(
      tx,
      {
        personaId: persona.id,
        threadId,
        content: `Nova tema „${excerpt(text.title, 80)}“ u zajednici ${community.name}.`,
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
        resultId: threadId,
        threadId,
      },
      now,
    );
    return { status: "published", id: threadId, actionId: action.id, replayed: false };
  });
}

export function normalizeTags(tags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const tag = raw.trim().toLowerCase().replace(/\s+/g, "-").slice(0, 32);
    if (tag.length === 0 || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
    if (out.length === 8) break;
  }
  return out;
}

export async function getThreadById(db: DbOrTx, id: string): Promise<ThreadRow | null> {
  const rows = await db.select().from(threads).where(eq(threads.id, id)).limit(1);
  return rows[0] ?? null;
}
