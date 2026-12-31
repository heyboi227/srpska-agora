import { randomUUID } from "node:crypto";
import { and, eq, gt, inArray, isNotNull, isNull, min, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { articles, stories } from "@/lib/db/schema";
import { matchNews, readNewsWords, weighWords, type NewsText } from "./matching";

/**
 * Groups articles about one event into a story. Whether two articles report the
 * same event is decided in `matching.ts`; this file decides which story an
 * article joins, and keeps the result in the database.
 */

const HOUR = 3_600_000;
/** From the first to the last article of a story. */
const STORY_SPAN_MS = 48 * HOUR;

export interface GroupableArticle extends NewsText {
  id: string;
  sourceId: string;
  publishedAt: Date;
  /** Only the day is known, as with the releases of an institution. */
  publishedDateOnly: boolean;
  /** null until the article is given a story; a given story never changes. */
  storyId: string | null;
}

/**
 * Finds a story for every article that has none, oldest first. An article joins
 * the story where it matches at least half of the articles, and the best one
 * when there are several; otherwise it starts a new story. All the given
 * articles together tell which words are rare.
 */
export function assignStories(
  given: readonly GroupableArticle[],
  newId: () => string = randomUUID,
): Map<string, string> {
  const all = given.map((article) => ({
    ...article,
    at: article.publishedAt.getTime(),
    words: readNewsWords(article),
  }));
  type Article = (typeof all)[number];
  const weigh = weighWords(all.map((article) => article.words));

  /** How well an article fits a story, or null when it does not belong there. */
  const fit = (article: Article, story: readonly Article[]): number | null => {
    const times = [article.at, ...story.map((other) => other.at)];
    if (Math.max(...times) - Math.min(...times) > STORY_SPAN_MS) return null;
    // Releases that an institution dates only by the day read alike, but each is its own news.
    const isAnotherRelease = (other: Article) =>
      other.sourceId === article.sourceId &&
      other.publishedDateOnly &&
      article.publishedDateOnly;
    if (story.some(isAnotherRelease)) return null;
    const matches = story.map((other) =>
      matchNews(article.words, other.words, {
        weigh,
        hoursApart: Math.abs(article.at - other.at) / HOUR,
        samePublisher: article.sourceId === other.sourceId,
      }),
    );
    if (matches.filter((match) => match.isSame).length * 2 < story.length) return null;
    return matches.reduce((sum, match) => sum + match.evidence, 0) / story.length;
  };

  const known = new Map<string, Article[]>();
  const join = (storyId: string, article: Article) => {
    const story = known.get(storyId);
    if (story) story.push(article);
    else known.set(storyId, [article]);
  };
  for (const article of all) if (article.storyId) join(article.storyId, article);

  const assigned = new Map<string, string>();
  const waiting = all
    .filter((article) => article.storyId === null)
    .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
  for (const article of waiting) {
    let best: { storyId: string; value: number } | null = null;
    for (const [storyId, story] of known) {
      const value = fit(article, story);
      if (value !== null && (!best || value > best.value)) best = { storyId, value };
    }
    const storyId = best?.storyId ?? newId();
    join(storyId, article);
    assigned.set(article.id, storyId);
  }
  return assigned;
}

export interface GroupingResult {
  /** Articles that were given a story. */
  grouped: number;
  /** Stories that did not exist before. */
  started: number;
}

/**
 * Gives a story to every article of the last `maxAgeMs` that has none, and moves
 * a story's first publication back when an older article turns up. The reader
 * calls it in the transaction that stores the articles, so readers never see an
 * article without a story.
 */
export async function groupArticles(
  db: DbOrTx,
  { now, maxAgeMs }: { now: Date; maxAgeMs: number },
): Promise<GroupingResult> {
  return db.transaction(async (tx) => {
    // One grouping at a time; two could each start a story about the same event.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('agora:stories'))`);
    const recent = await tx
      .select({
        id: articles.id,
        sourceId: articles.sourceId,
        title: articles.title,
        excerpt: articles.excerpt,
        publishedAt: articles.publishedAt,
        publishedDateOnly: articles.publishedDateOnly,
        storyId: articles.storyId,
      })
      .from(articles)
      .where(
        and(
          eq(articles.isFixture, false),
          gt(articles.publishedAt, new Date(now.getTime() - maxAgeMs - STORY_SPAN_MS)),
        ),
      );
    const assigned = assignStories(recent);

    const existing = new Set(recent.map((article) => article.storyId));
    const members = new Map<string, string[]>();
    for (const [articleId, storyId] of assigned) {
      members.set(storyId, [...(members.get(storyId) ?? []), articleId]);
    }
    const started = [...members.keys()].filter((storyId) => !existing.has(storyId));
    if (started.length > 0) {
      // Replaced below by the first publication among the articles.
      const values = started.map((id) => ({ id, firstPublishedAt: now, createdAt: now }));
      await tx.insert(stories).values(values);
    }
    for (const [storyId, articleIds] of members) {
      await tx.update(articles).set({ storyId }).where(inArray(articles.id, articleIds));
    }

    const earliest = tx
      .select({ storyId: articles.storyId, at: min(articles.publishedAt).as("at") })
      .from(articles)
      .where(isNotNull(articles.storyId))
      .groupBy(articles.storyId)
      .as("earliest");
    await tx
      .update(stories)
      .set({ firstPublishedAt: sql`${earliest.at}` })
      .from(earliest)
      .where(and(eq(stories.id, earliest.storyId), gt(stories.firstPublishedAt, earliest.at)));
    return { grouped: assigned.size, started: started.length };
  });
}

/**
 * Hidden stories stay out of the public pages, together with whatever joins
 * them later. A story can have a discussion, so `moderateStory` decides.
 */
export async function setStoryHidden(
  db: DbOrTx,
  input: { storyId: string; hidden: boolean; accountId: string | null; now: Date },
): Promise<void> {
  await db
    .update(stories)
    .set(
      input.hidden
        ? { hiddenAt: input.now, hiddenByAccountId: input.accountId }
        : { hiddenAt: null, hiddenByAccountId: null },
    )
    .where(
      and(
        eq(stories.id, input.storyId),
        input.hidden ? isNull(stories.hiddenAt) : isNotNull(stories.hiddenAt),
      ),
    );
}

/** Takes the forum's note off a story, or lets it have one again. */
export async function setNoteRemoved(
  db: DbOrTx,
  input: { storyId: string; removed: boolean; accountId: string; now: Date },
): Promise<void> {
  await db
    .update(stories)
    .set(
      input.removed
        ? { noteRemovedAt: input.now, noteRemovedByAccountId: input.accountId }
        : { noteRemovedAt: null, noteRemovedByAccountId: null },
    )
    .where(
      and(
        eq(stories.id, input.storyId),
        input.removed ? isNull(stories.noteRemovedAt) : isNotNull(stories.noteRemovedAt),
      ),
    );
}
