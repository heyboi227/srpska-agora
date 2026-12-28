import { asc, desc, eq, sql } from "drizzle-orm";
import type { AgoraConfig } from "@/lib/config/schema";
import type { DbOrTx } from "@/lib/db/client";
import { articles, feedReads, sources } from "@/lib/db/schema";
import { newsState, type NewsState } from "@/lib/news/panel";
import { rankStories } from "@/lib/news/ranking";
import type { SourceRow } from "@/lib/news/registry";
import { listStories, type NewsStory } from "./stories";

const HOUR_MS = 3_600_000;

export type SourceListItem = SourceRow & { articleCount: number };

export async function listSources(db: DbOrTx): Promise<SourceListItem[]> {
  const rows = await db
    .select({
      source: sources,
      articleCount: sql<number>`(select count(*)::int from ${articles} where ${articles.sourceId} = ${sources.id})`,
    })
    .from(sources)
    .orderBy(
      desc(sources.isEnabled),
      asc(sources.isFixture),
      asc(sources.accessStatus),
      asc(sources.publisherName),
    );
  return rows.map(({ source, articleCount }) => ({ ...source, articleCount }));
}

export interface DemoArticle {
  id: string;
  title: string;
  /** The forum's own note. */
  summary: string;
  canonicalUrl: string;
  publishedAt: Date;
  publisher: string;
}

/** The labelled examples a fresh installation shows until a real source is on. */
export async function listDemoArticles(db: DbOrTx, limit: number): Promise<DemoArticle[]> {
  return db
    .select({
      id: articles.id,
      title: articles.title,
      summary: articles.summary,
      canonicalUrl: articles.canonicalUrl,
      publishedAt: articles.publishedAt,
      publisher: sources.publisherName,
    })
    .from(articles)
    .innerJoin(sources, eq(sources.id, articles.sourceId))
    .where(eq(articles.isFixture, true))
    .orderBy(desc(articles.publishedAt), articles.id)
    .limit(limit);
}

export interface ReadingStatus {
  readFeeds: boolean;
  enabledSources: number;
  failingSources: number;
  /** The latest successful read of a source that is on now. */
  lastSuccessAt: Date | null;
  realArticles: number;
}

export async function getReadingStatus(
  db: DbOrTx,
  config: AgoraConfig,
): Promise<ReadingStatus> {
  const live = sql`${sources.isEnabled} and not ${sources.isFixture}`;
  const [row] = await db
    .select({
      enabled: sql<number>`count(*) filter (where ${live})::int`,
      failing: sql<number>`count(*) filter (where ${live} and ${sources.consecutiveFailures} > 0)::int`,
      lastSuccess: sql<
        Date | string | null
      >`max(${sources.lastSuccessfulFetchAt}) filter (where ${live})`,
      realArticles: sql<number>`(select count(*)::int from ${articles} where not ${articles.isFixture})`,
    })
    .from(sources);
  return {
    readFeeds: config.news.readFeeds,
    enabledSources: row?.enabled ?? 0,
    failingSources: row?.failing ?? 0,
    lastSuccessAt: row?.lastSuccess ? new Date(row.lastSuccess) : null,
    realArticles: row?.realArticles ?? 0,
  };
}

export interface NewsOverview {
  state: NewsState;
  status: ReadingStatus;
  /** Real stories, best first. */
  stories: NewsStory[];
  /** All stories fresh enough for the panel, shown or not. */
  freshStories: number;
  /** Labelled examples, only while no real source is on. */
  examples: DemoArticle[];
}

/**
 * Everything the news panel shows. A higher `limit` continues the same order, so
 * the first `maxFeaturedStories` are always the ones readers see.
 */
export async function getNewsOverview(
  db: DbOrTx,
  config: AgoraConfig,
  { now, limit = config.news.maxFeaturedStories }: { now: Date; limit?: number },
): Promise<NewsOverview> {
  const { featuredFreshnessHours, rssPollMinutes } = config.news;
  const status = await getReadingStatus(db, config);
  const fresh = await listStories(db, {
    since: new Date(now.getTime() - featuredFreshnessHours * HOUR_MS),
    hidden: false,
  });
  const state = newsState({
    ...status,
    freshStories: fresh.length,
    pollMinutes: rssPollMinutes,
    now,
  });
  return {
    state,
    status,
    stories: rankStories(fresh, { now, limit }),
    freshStories: fresh.length,
    examples: state === "demo" ? await listDemoArticles(db, limit) : [],
  };
}

export type FeedReadItem = typeof feedReads.$inferSelect & { publisher: string };

export async function listFeedReads(db: DbOrTx, limit: number): Promise<FeedReadItem[]> {
  const rows = await db
    .select({ read: feedReads, publisher: sources.publisherName })
    .from(feedReads)
    .innerJoin(sources, eq(sources.id, feedReads.sourceId))
    .orderBy(desc(feedReads.startedAt), feedReads.id)
    .limit(limit);
  return rows.map(({ read, publisher }) => ({ ...read, publisher }));
}
