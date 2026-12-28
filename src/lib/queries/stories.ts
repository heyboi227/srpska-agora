import { and, asc, eq, gt, isNotNull, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { articles, sources, stories } from "@/lib/db/schema";
import { countIndependentSources, type ArticleOrigin } from "@/lib/news/origins";

export interface StoryArticle {
  id: string;
  title: string;
  canonicalUrl: string;
  publishedAt: Date;
  publishedDateOnly: boolean;
  publisher: string;
  /** Whom the publisher credits: an agency, another publisher, an author. */
  originCredit: string | null;
}

export interface NewsStory {
  id: string;
  firstPublishedAt: Date;
  hiddenAt: Date | null;
  /** The first article; its headline stands for the story. */
  lead: StoryArticle;
  /** The other articles, oldest first. */
  others: StoryArticle[];
  publishers: number;
  independentSources: number;
}

/**
 * Stories first published after `since`, newest first. Only articles from
 * sources that are on count, so a story can lose its lead, or disappear, when a
 * source is switched off.
 */
export async function listStories(
  db: DbOrTx,
  { since, hidden }: { since: Date; hidden: boolean },
): Promise<NewsStory[]> {
  const rows = await db
    .select({
      storyId: stories.id,
      firstPublishedAt: stories.firstPublishedAt,
      hiddenAt: stories.hiddenAt,
      article: {
        id: articles.id,
        title: articles.title,
        canonicalUrl: articles.canonicalUrl,
        publishedAt: articles.publishedAt,
        publishedDateOnly: articles.publishedDateOnly,
        publisher: sources.publisherName,
        originCredit: articles.originCredit,
      },
      // For counting only: the excerpt must not leave this function.
      excerpt: articles.excerpt,
      sourceId: articles.sourceId,
      ownershipGroup: sources.ownershipGroup,
    })
    .from(stories)
    .innerJoin(articles, eq(articles.storyId, stories.id))
    .innerJoin(sources, eq(sources.id, articles.sourceId))
    .where(
      and(
        eq(sources.isEnabled, true),
        gt(stories.firstPublishedAt, since),
        hidden ? isNotNull(stories.hiddenAt) : isNull(stories.hiddenAt),
      ),
    )
    .orderBy(asc(articles.publishedAt), articles.id);

  const found = new Map<string, NewsStory>();
  const origins = new Map<string, ArticleOrigin[]>();
  for (const { storyId, firstPublishedAt, hiddenAt, article, ...facts } of rows) {
    const story = found.get(storyId);
    if (story) story.others.push(article);
    else {
      found.set(storyId, {
        id: storyId,
        firstPublishedAt,
        hiddenAt,
        lead: article,
        others: [],
        publishers: 0,
        independentSources: 0,
      });
    }
    const origin = { ...facts, ...article };
    origins.set(storyId, [...(origins.get(storyId) ?? []), origin]);
  }
  for (const story of found.values()) {
    const all = origins.get(story.id) ?? [];
    story.publishers = new Set(all.map((origin) => origin.sourceId)).size;
    story.independentSources = countIndependentSources(all);
  }
  return [...found.values()].sort(
    (a, b) => b.firstPublishedAt.getTime() - a.firstPublishedAt.getTime(),
  );
}
