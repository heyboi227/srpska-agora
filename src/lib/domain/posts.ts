import { and, eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { agentActions, articles, citations, sources } from "@/lib/db/schema";
import type { GateInput } from "@/lib/gates/publication-gate";
import { publicationTime } from "@/lib/news/dates";
import type { EvidencedClaim, FactItem, QuotedCitation } from "@/lib/providers/types";
import { isUuid } from "@/lib/uuid";
import type { ActionRow } from "./actions";
import {
  gateInputFor,
  judgePost,
  keptCitations,
  type CorrectDraft,
  type JudgedPost,
  type PostDraft,
  type PostSetting,
} from "./compose-post";
import type { ServiceContext } from "./context";
import type { Discussion } from "./discussions";
import { excerpt } from "./text";

/**
 * What threads, comments and their revisions have in common on the way to
 * publication: the facts a draft is held against, its one chance of a
 * correction, the gate, and the citations that are stored with it.
 */

export interface PostReview extends Pick<PostSetting, "kind" | "notes" | "voice" | "context"> {
  action: ActionRow;
  draft: PostDraft;
  /** Revisions only: what the published text cites. */
  earlier?: readonly QuotedCitation[];
  /** Set in a thread about a news story, whose facts are then the only ones. */
  discussion: Discussion | null;
  /** What only a new thread is asked. */
  checkTopic?: (
    draft: PostDraft,
  ) => Promise<Pick<GateInput, "similarThreads" | "exceedsPartyPolitics">>;
  correct?: CorrectDraft;
}

/** Takes a draft through the publication gate and lets its author correct it once. */
export async function reviewPost(
  { action, draft, earlier = [], discussion, checkTopic, correct, ...post }: PostReview,
  ctx: ServiceContext,
): Promise<JudgedPost> {
  const setting = { ...post, news: discussion?.thread, seed: action.actionKey };
  const prepare = async (current: PostDraft): Promise<GateInput> => {
    const kept = keptCitations(current, earlier);
    const citedIds = new Set([...current.citations, ...kept].map(({ source }) => source));
    const evidence = discussion?.brief.facts ?? (await loadEvidence(ctx.db, [...citedIds]));
    const offered = new Set(evidence.map(({ id }) => id));
    const citations = [
      ...current.citations,
      ...kept.filter(({ source }) => offered.has(source)),
    ];
    const sourced = new Set(citations.map(({ sentence }) => sentence));
    return {
      ...gateInputFor({ ...current, citations }, setting, evidence),
      outdated: kept.map(({ sentence }) => sentence).filter((text) => !sourced.has(text)),
      ...(await checkTopic?.(current)),
    };
  };
  const correctAndStore: CorrectDraft = async (stopped, why) => {
    const corrected = (await correct?.(stopped, why)) ?? null;
    if (corrected) {
      // For a retry, and for the administrator to read when the gate stops it.
      await ctx.db
        .update(agentActions)
        .set({ payload: { ...action.payload, ...corrected } })
        .where(eq(agentActions.id, action.id));
    }
    return corrected;
  };
  return judgePost(draft, prepare, correctAndStore, {
    config: ctx.config,
    validator: ctx.providers.validation,
    now: ctx.now(),
    transientValidatorErrors: ctx.transientValidatorErrors,
  });
}

/** The articles behind the claimed ids. An id that is none, or nobody's, is simply missing. */
async function loadEvidence(db: DbOrTx, claimedIds: string[]): Promise<FactItem[]> {
  const articleIds = claimedIds.filter(isUuid);
  if (articleIds.length === 0) return [];
  const rows = await db
    .select({
      id: articles.id,
      publisher: sources.publisherName,
      title: articles.title,
      summary: articles.summary,
      publishedAt: articles.publishedAt,
      publishedDateOnly: articles.publishedDateOnly,
    })
    .from(articles)
    .innerJoin(sources, eq(sources.id, articles.sourceId))
    .where(inArray(articles.id, articleIds));
  return rows.map(({ id, publisher, title, summary, ...time }) => ({
    id,
    publisher,
    title,
    summary,
    publishedAt: publicationTime(time),
  }));
}

export interface PostTarget {
  targetType: "thread" | "comment";
  targetId: string;
}

const citedBy = ({ targetType, targetId }: PostTarget) =>
  and(eq(citations.targetType, targetType), eq(citations.targetId, targetId));

export async function loadCitations(db: DbOrTx, post: PostTarget): Promise<QuotedCitation[]> {
  return db
    .select({ source: citations.articleId, sentence: citations.claimExcerpt })
    .from(citations)
    .where(citedBy(post));
}

/** As wide as the column. */
const MAX_STORED_SENTENCE = 400;

/** Stores what a post cites, in place of what an earlier version of it cited. */
export async function storeCitations(
  tx: DbOrTx,
  post: PostTarget,
  claims: readonly EvidencedClaim[],
  now: Date,
): Promise<void> {
  await tx.delete(citations).where(citedBy(post));
  const rows = claims.flatMap(({ text, evidenceIds }) =>
    evidenceIds.map((articleId) => ({
      ...post,
      articleId,
      claimExcerpt: excerpt(text, MAX_STORED_SENTENCE),
      createdAt: now,
    })),
  );
  if (rows.length > 0) await tx.insert(citations).values(rows);
}
