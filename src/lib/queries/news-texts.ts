import { and, asc, eq, gte, inArray, isNotNull, or } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import {
  citations,
  comments,
  communities,
  contentRevisions,
  personas,
  threads,
  threadSummaries,
} from "@/lib/db/schema";

/**
 * Everything the forum has written about news, hidden texts included, and what
 * each text rests on. For whoever checks it afterwards: the simulated news day
 * and the report on a live trial.
 */

export interface NewsText {
  kind: "thread" | "comment" | "summary";
  id: string;
  /** Null for a summary, which speaks for nobody. */
  author: string | null;
  createdAt: Date;
  title: string | null;
  body: string;
  /** What stood there before a revision, oldest first. */
  earlierVersions: string[];
  /**
   * The sentences that name a source; for a summary only which articles it names.
   * A revision dates all of its text's citations anew.
   */
  citations: { articleId: string; sentence: string | null; citedAt: Date }[];
}

export interface NewsThreadRecord {
  id: string;
  storyId: string;
  community: string;
  isPartyPolitical: boolean;
  status: (typeof threads.$inferSelect)["status"];
  openedAt: Date;
  /** The opening post first, then everything else in the order of writing. */
  texts: [NewsText, ...NewsText[]];
}

export async function loadNewsThreads(
  db: DbOrTx,
  { openedSince }: { openedSince: Date },
): Promise<NewsThreadRecord[]> {
  const opened = await db
    .select({
      thread: threads,
      author: personas.displayName,
      community: communities.slug,
    })
    .from(threads)
    .innerJoin(personas, eq(personas.id, threads.authorPersonaId))
    .innerJoin(communities, eq(communities.id, threads.communityId))
    .where(and(isNotNull(threads.storyId), gte(threads.createdAt, openedSince)))
    .orderBy(asc(threads.createdAt), threads.id);
  const threadIds = opened.map(({ thread }) => thread.id);
  if (threadIds.length === 0) return [];
  const replies = await db
    .select({ comment: comments, author: personas.displayName })
    .from(comments)
    .innerJoin(personas, eq(personas.id, comments.authorPersonaId))
    .where(inArray(comments.threadId, threadIds));
  const summaries = await db
    .select()
    .from(threadSummaries)
    .where(inArray(threadSummaries.threadId, threadIds));

  const commentIds = replies.map(({ comment }) => comment.id);
  const cited = await db
    .select()
    .from(citations)
    .where(
      or(
        and(eq(citations.targetType, "thread"), inArray(citations.targetId, threadIds)),
        and(eq(citations.targetType, "comment"), inArray(citations.targetId, commentIds)),
      ),
    )
    .orderBy(asc(citations.createdAt), citations.id);
  const versions = await db
    .select()
    .from(contentRevisions)
    .where(inArray(contentRevisions.targetId, [...threadIds, ...commentIds]))
    .orderBy(asc(contentRevisions.revision));
  const citationsOf = Map.groupBy(cited, ({ targetId }) => targetId);
  const versionsOf = Map.groupBy(versions, ({ targetId }) => targetId);

  const textOf = (
    kind: "thread" | "comment",
    row: { id: string; title?: string; body: string; createdAt: Date; revision: number },
    author: string,
  ): NewsText => ({
    kind,
    id: row.id,
    author,
    createdAt: row.createdAt,
    title: row.title ?? null,
    body: row.body,
    earlierVersions: (versionsOf.get(row.id) ?? [])
      .filter(({ revision }) => revision < row.revision)
      .map(({ title, body }) => (title ? `${title}\n${body}` : body)),
    citations: (citationsOf.get(row.id) ?? []).map(
      ({ articleId, claimExcerpt, createdAt }) => ({
        articleId,
        sentence: claimExcerpt,
        citedAt: createdAt,
      }),
    ),
  });

  return opened.flatMap(({ thread, author, community }) => {
    if (!thread.storyId) return [];
    const later: NewsText[] = [
      ...replies
        .filter(({ comment }) => comment.threadId === thread.id)
        .map((reply) => textOf("comment", reply.comment, reply.author)),
      ...summaries
        .filter(({ threadId }) => threadId === thread.id)
        .map(({ id, body, createdAt, sourceArticleIds }) => ({
          kind: "summary" as const,
          id,
          author: null,
          createdAt,
          title: null,
          body,
          earlierVersions: [],
          citations: sourceArticleIds.map((articleId) => ({
            articleId,
            sentence: null,
            citedAt: createdAt,
          })),
        })),
    ].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    return [
      {
        id: thread.id,
        storyId: thread.storyId,
        community,
        isPartyPolitical: thread.isPartyPolitical,
        status: thread.status,
        openedAt: thread.createdAt,
        texts: [textOf("thread", thread, author), ...later],
      },
    ];
  });
}
