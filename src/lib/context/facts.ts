import { and, desc, eq, inArray, or } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { articles, citations, comments, sources } from "@/lib/db/schema";
import type { Discussion } from "@/lib/domain/discussions";
import { publicationTime } from "@/lib/news/dates";
import type { FactItem, GenerationRequest, QuotedCitation } from "@/lib/providers/types";
import { clip } from "./budget";

/**
 * Articles cited by a thread or by its published comments, newest publication
 * first. Citations on hidden or quarantined comments are not offered.
 */
export async function loadThreadFacts(
  db: DbOrTx,
  threadId: string,
  limit: number,
  summaryChars: number,
): Promise<FactItem[]> {
  const publishedComments = db
    .select({ id: comments.id })
    .from(comments)
    .where(and(eq(comments.threadId, threadId), eq(comments.status, "published")));
  const rows = await db
    .selectDistinct({
      id: articles.id,
      publisher: sources.publisherName,
      title: articles.title,
      summary: articles.summary,
      publishedAt: articles.publishedAt,
      publishedDateOnly: articles.publishedDateOnly,
    })
    .from(citations)
    .innerJoin(articles, eq(articles.id, citations.articleId))
    .innerJoin(sources, eq(sources.id, articles.sourceId))
    .where(
      or(
        and(eq(citations.targetType, "thread"), eq(citations.targetId, threadId)),
        and(
          eq(citations.targetType, "comment"),
          inArray(citations.targetId, publishedComments),
        ),
      ),
    )
    .orderBy(desc(articles.publishedAt), articles.id)
    .limit(limit);
  return rows.map((row) => ({
    id: row.id,
    publisher: row.publisher,
    title: row.title,
    summary: clip(row.summary.replace(/\s+/g, " ").trim(), summaryChars),
    publishedAt: publicationTime(row),
  }));
}

/** The names under which a model got its facts, with the articles they stand for. */
export type FactNames = ReadonlyMap<string, string>;

/**
 * The facts as a model gets to read them: those of the thread or, in a
 * discussion about news, those of its story. An article goes by a short name,
 * "S1" or "S2", because a model could garble its id.
 */
export function presentFacts(
  facts: readonly FactItem[],
  discussion?: Discussion | null,
): Pick<GenerationRequest["context"], "facts" | "story"> & { names: FactNames } {
  const offered = discussion?.brief.facts ?? facts;
  const nameOf = new Map(offered.map(({ id }, index) => [id, `S${index + 1}`]));
  const names = new Map([...nameOf].map(([id, name]) => [name, id]));
  const rename = (id: string) => nameOf.get(id) ?? id;
  if (!discussion) {
    return { names, facts: facts.map((fact) => ({ ...fact, id: rename(fact.id) })) };
  }
  const { brief, newArticleIds } = discussion;
  return {
    names,
    story: {
      headlines: brief.facts.map(({ id, publisher, title, publishedAt }) => ({
        id: rename(id),
        publisher,
        title,
        publishedAt,
        isNew: newArticleIds.has(id),
      })),
      report: brief.report.map(({ text, evidenceIds }) => ({
        text,
        evidenceIds: evidenceIds.map(rename),
      })),
      unclear: brief.unclear,
    },
  };
}

/** Back from names to article ids. The gate refuses a source that nobody offered. */
export const translateCitations = (
  citations: readonly QuotedCitation[],
  names: FactNames,
): QuotedCitation[] =>
  citations.map(({ source, sentence }) => ({ source: names.get(source) ?? source, sentence }));
