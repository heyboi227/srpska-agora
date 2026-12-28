import { and, asc, eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { articles, citations, sources } from "@/lib/db/schema";

/** An article that a post relies on. */
export interface CitedSource {
  id: string;
  title: string;
  canonicalUrl: string;
  publisher: string;
  isFixture: boolean;
  publishedAt: Date;
  /** The sentences of the post that it supports; none where the text relies on it as a whole. */
  sentences: string[];
}

/** What these posts cite, by post, in the order of their text. */
export async function listCitedSources(
  db: DbOrTx,
  targetType: "thread" | "comment",
  posts: readonly { id: string; body: string }[],
): Promise<Map<string, CitedSource[]>> {
  const bodies = new Map(posts.map(({ id, body }) => [id, body.replace(/\s+/g, " ")]));
  const cited = new Map<string, CitedSource[]>();
  if (bodies.size === 0) return cited;
  const rows = await db
    .select({
      postId: citations.targetId,
      sentence: citations.claimExcerpt,
      source: {
        id: articles.id,
        title: articles.title,
        canonicalUrl: articles.canonicalUrl,
        publisher: sources.publisherName,
        isFixture: articles.isFixture,
        publishedAt: articles.publishedAt,
      },
    })
    .from(citations)
    .innerJoin(articles, eq(articles.id, citations.articleId))
    .innerJoin(sources, eq(sources.id, articles.sourceId))
    .where(
      and(
        eq(citations.targetType, targetType),
        inArray(citations.targetId, [...bodies.keys()]),
      ),
    )
    .orderBy(asc(articles.publishedAt), articles.id);

  // A long sentence is stored without its end.
  const placeOf = ({ postId, sentence }: (typeof rows)[number]) =>
    bodies.get(postId)?.indexOf(sentence.replace(/…$/, "")) ?? 0;
  for (const row of rows.sort((a, b) => placeOf(a) - placeOf(b))) {
    const found = cited.get(row.postId) ?? [];
    cited.set(row.postId, found);
    const known = found.find(({ id }) => id === row.source.id);
    if (known) known.sentences.push(row.sentence);
    else found.push({ ...row.source, sentences: [row.sentence] });
  }
  return cited;
}
