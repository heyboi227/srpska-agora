import { eq } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { articles, sources, stories } from "@/lib/db/schema";
import { hashContent } from "@/lib/news/items";

/** Publishers, articles and stories put straight into the database, without a feed. */

export async function addSource(
  db: Db,
  name: string,
  { isFixture = false, ownershipGroup = null as string | null } = {},
): Promise<void> {
  await db.insert(sources).values({
    slug: name,
    publisherName: name,
    websiteUrl: `https://www.${name}.example/`,
    accessKind: isFixture ? "fixture" : "rss",
    accessStatus: "cleared",
    category: "vesti",
    language: "sr",
    ownershipGroup,
    fetchPolicy: { intervalMinutes: 30, maxItemsPerFetch: 50, storeExcerptsOnly: true },
    isEnabled: !isFixture,
    isFixture,
  });
}

export interface NewArticle {
  source: string;
  title: string;
  excerpt?: string;
  at: Date;
  storyId?: string;
}

let added = 0;
export async function addArticle(
  db: Db,
  { source, title, excerpt = "", at, storyId }: NewArticle,
): Promise<string> {
  added += 1;
  const [publisher] = await db.select().from(sources).where(eq(sources.slug, source));
  if (!publisher) throw new Error(`no source ${source}`);
  const [row] = await db
    .insert(articles)
    .values({
      sourceId: publisher.id,
      storyId,
      canonicalUrl: `https://www.${source}.example/${added}`,
      title,
      excerpt,
      language: "sr",
      publishedAt: at,
      retrievedAt: at,
      contentHash: hashContent(title, excerpt),
      isFixture: publisher.isFixture,
    })
    .returning({ id: articles.id });
  if (!row) throw new Error("no article");
  return row.id;
}

/** One story out of these articles, whatever their words; missing publishers are added. */
export async function addStory(
  db: Db,
  news: readonly Omit<NewArticle, "storyId">[],
): Promise<{ storyId: string; articleIds: string[] }> {
  const firstPublishedAt = new Date(Math.min(...news.map(({ at }) => at.getTime())));
  const [story] = await db
    .insert(stories)
    .values({ firstPublishedAt, createdAt: firstPublishedAt })
    .returning({ id: stories.id });
  if (!story) throw new Error("no story");
  const articleIds: string[] = [];
  for (const item of news) {
    if ((await db.$count(sources, eq(sources.slug, item.source))) === 0) {
      await addSource(db, item.source);
    }
    articleIds.push(await addArticle(db, { ...item, storyId: story.id }));
  }
  return { storyId: story.id, articleIds };
}

/** The publisher changes a text, as the feed reader would store it. */
export async function changeArticle(
  db: Db,
  id: string,
  { title, excerpt }: { title: string; excerpt: string },
): Promise<void> {
  await db
    .update(articles)
    .set({ title, excerpt, contentHash: hashContent(title, excerpt) })
    .where(eq(articles.id, id));
}

export async function switchSource(db: Db, name: string, isEnabled: boolean): Promise<void> {
  await db.update(sources).set({ isEnabled }).where(eq(sources.slug, name));
}
