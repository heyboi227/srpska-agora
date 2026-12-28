import { and, asc, desc, eq, gt, inArray, isNotNull, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { articles, sources, stories, storyNotes } from "@/lib/db/schema";
import type { StoryRecord } from "./note-state";

/**
 * Stories with everything the forum keeps about them, the publishers' texts
 * included, which no page may show. Pages read stories through
 * `queries/stories.ts`. Only articles from sources that are on count: a story
 * can lose its lead, or disappear, when a source is switched off.
 */
export async function loadStories(
  db: DbOrTx,
  which: { since: Date; hidden: boolean } | { id: string },
): Promise<StoryRecord[]> {
  const rows = await db
    .select({
      story: {
        id: stories.id,
        firstPublishedAt: stories.firstPublishedAt,
        hiddenAt: stories.hiddenAt,
        noteRemovedAt: stories.noteRemovedAt,
      },
      article: {
        id: articles.id,
        title: articles.title,
        excerpt: articles.excerpt,
        canonicalUrl: articles.canonicalUrl,
        publishedAt: articles.publishedAt,
        publishedDateOnly: articles.publishedDateOnly,
        contentHash: articles.contentHash,
        retrievedAt: articles.retrievedAt,
        contentChangedAt: articles.contentChangedAt,
        sourceId: articles.sourceId,
        publisher: sources.publisherName,
        ownershipGroup: sources.ownershipGroup,
        originCredit: articles.originCredit,
      },
    })
    .from(stories)
    .innerJoin(articles, eq(articles.storyId, stories.id))
    .innerJoin(sources, eq(sources.id, articles.sourceId))
    .where(
      and(
        eq(sources.isEnabled, true),
        "id" in which
          ? eq(stories.id, which.id)
          : and(
              gt(stories.firstPublishedAt, which.since),
              which.hidden ? isNotNull(stories.hiddenAt) : isNull(stories.hiddenAt),
            ),
      ),
    )
    .orderBy(asc(articles.publishedAt), articles.id);
  if (rows.length === 0) return [];

  const found = new Map<string, StoryRecord>();
  for (const { story, article } of rows) {
    const known = found.get(story.id);
    if (known) known.articles.push(article);
    else found.set(story.id, { ...story, articles: [article], notes: [] });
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
