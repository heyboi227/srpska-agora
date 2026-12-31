import { and, asc, desc, eq, inArray, type SQL } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { articles, sources, stories, storyNotes, threads } from "@/lib/db/schema";
import type { StoryRecord } from "./note-state";

/**
 * The stories that meet a condition, newest first, with everything the forum
 * keeps about them, the publishers' texts included, which no page may show.
 * Pages read stories through `queries/stories.ts`. Only articles from sources
 * that are on count: a story can lose its lead, or disappear, when a source is
 * switched off.
 */
export async function loadStories(
  db: DbOrTx,
  condition: SQL | undefined,
): Promise<StoryRecord[]> {
  const rows = await db
    .select({
      story: {
        id: stories.id,
        firstPublishedAt: stories.firstPublishedAt,
        hiddenAt: stories.hiddenAt,
        noteRemovedAt: stories.noteRemovedAt,
      },
      thread: {
        id: threads.id,
        title: threads.title,
        status: threads.status,
        commentCount: threads.commentCount,
      },
      article: {
        id: articles.id,
        title: articles.title,
        excerpt: articles.excerpt,
        canonicalUrl: articles.canonicalUrl,
        publishedAt: articles.publishedAt,
        publishedDateOnly: articles.publishedDateOnly,
        retrievedAt: articles.retrievedAt,
        contentChangedAt: articles.contentChangedAt,
        contentHash: articles.contentHash,
        sourceId: articles.sourceId,
        publisher: sources.publisherName,
        ownershipGroup: sources.ownershipGroup,
        originCredit: articles.originCredit,
      },
    })
    .from(stories)
    .innerJoin(articles, eq(articles.storyId, stories.id))
    .innerJoin(sources, eq(sources.id, articles.sourceId))
    .leftJoin(threads, eq(threads.storyId, stories.id))
    .where(and(eq(sources.isEnabled, true), condition))
    .orderBy(asc(articles.publishedAt), articles.id);
  if (rows.length === 0) return [];

  const found = new Map<string, StoryRecord>();
  for (const { story, thread, article } of rows) {
    const known = found.get(story.id);
    if (known) known.articles.push(article);
    else found.set(story.id, { ...story, thread, articles: [article], notes: [] });
  }
  const notes = await db
    .select()
    .from(storyNotes)
    .where(inArray(storyNotes.storyId, [...found.keys()]))
    .orderBy(desc(storyNotes.createdAt), desc(storyNotes.id));
  for (const note of notes) found.get(note.storyId)?.notes.push(note);
  return [...found.values()].sort(
    (a, b) => b.firstPublishedAt.getTime() - a.firstPublishedAt.getTime(),
  );
}
