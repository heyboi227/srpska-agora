import { and, eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { agentActions, articles, citations, sources } from "@/lib/db/schema";
import {
  runFreeChecks,
  runPublicationGate,
  type GateInput,
  type GateReport,
} from "@/lib/gates/publication-gate";
import { publicationTime } from "@/lib/news/dates";
import { readClaims } from "@/lib/news/post-checks";
import type {
  DraftProblem,
  EvidencedClaim,
  FactItem,
  QuotedCitation,
} from "@/lib/providers/types";
import { isUuid } from "@/lib/uuid";
import type { ActionRow } from "./actions";
import type { ServiceContext } from "./context";
import type { Discussion } from "./discussions";
import { excerpt } from "./text";

/**
 * What threads, comments and their revisions have in common on the way to
 * publication: the facts a draft is held against, its one chance of a
 * correction, the gate, and the citations that are stored with it.
 */

type PostKind = "thread" | "comment" | "revision_thread" | "revision_comment";

export interface PostDraft {
  /** Threads only. A revision without one keeps the title. */
  title?: string;
  body: string;
  /** The sources are article ids. */
  citations: QuotedCitation[];
}

/** Why the free checks stopped a draft. */
export interface Refusal {
  problems: DraftProblem[];
  similarThreads: { title: string }[];
}

/**
 * Asked for a better draft when the free checks stop one, at most once and
 * before anything is paid for the final check. Null leaves the draft as it is.
 */
export type CorrectDraft = (stopped: PostDraft, why: Refusal) => Promise<PostDraft | null>;

export interface PostReview {
  action: ActionRow;
  kind: PostKind;
  draft: PostDraft;
  /** Public prose beside the post, such as the reason for a revision. */
  notes?: string[];
  context: GateInput["context"];
  /** Set in a thread about a news story, whose facts are then the only ones. */
  discussion: Discussion | null;
  /** What only a new thread is asked. */
  checkTopic?: (
    draft: PostDraft,
  ) => Promise<Pick<GateInput, "similarThreads" | "exceedsPartyPolitics">>;
  correct?: CorrectDraft;
}

export interface ReviewedPost {
  /** The draft that was judged last. */
  draft: PostDraft;
  input: GateInput;
  report: GateReport;
}

/** Takes a draft through the publication gate and lets its author correct it once. */
export async function reviewPost(
  { action, kind, draft, notes, context, discussion, checkTopic, correct }: PostReview,
  ctx: ServiceContext,
): Promise<ReviewedPost> {
  const prepare = async (post: PostDraft): Promise<GateInput> => {
    const claims = readClaims(post.body, post.citations);
    const claimedEvidenceIds = [...new Set(claims.flatMap(({ evidenceIds }) => evidenceIds))];
    return {
      kind,
      title: post.title ?? (kind === "revision_thread" ? context.threadTitle : undefined),
      body: post.body,
      notes,
      context,
      evidence: discussion?.brief.facts ?? (await loadEvidence(ctx.db, claimedEvidenceIds)),
      claimedEvidenceIds,
      claims,
      news: discussion?.thread,
      ...(await checkTopic?.(post)),
      seed: action.actionKey,
    };
  };

  let judged = draft;
  let input = await prepare(judged);
  const { problems } = runFreeChecks(input, ctx.config);
  if (correct && problems.length > 0) {
    const similarThreads = input.similarThreads ?? [];
    const corrected = await correct(judged, { problems, similarThreads });
    if (corrected) {
      judged = corrected;
      input = await prepare(judged);
      // For a retry, and for the administrator to read when the gate stops it.
      await ctx.db
        .update(agentActions)
        .set({ payload: { ...action.payload, ...corrected } })
        .where(eq(agentActions.id, action.id));
    }
  }
  const report = await runPublicationGate(input, {
    config: ctx.config,
    validator: ctx.providers.validation,
    now: ctx.now(),
    transientValidatorErrors: ctx.transientValidatorErrors,
  });
  return { draft: judged, input, report };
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
