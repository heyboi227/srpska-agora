import { and, asc, desc, eq, gt, sql } from "drizzle-orm";
import type { AgoraConfig } from "@/lib/config/schema";
import type { DbOrTx } from "@/lib/db/client";
import { articles, feedReads, sources } from "@/lib/db/schema";
import { newsState, type NewsState } from "@/lib/news/panel";
import type { SourceRow } from "@/lib/news/registry";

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

export interface NewsItem {
  id: string;
  title: string;
  /** The forum's own note; empty for real articles until one is written. */
  summary: string;
  canonicalUrl: string;
  publishedAt: Date;
  publishedDateOnly: boolean;
  isFixture: boolean;
  publisher: string;
}

const newsColumns = {
  id: articles.id,
  title: articles.title,
  summary: articles.summary,
  canonicalUrl: articles.canonicalUrl,
  publishedAt: articles.publishedAt,
  publishedDateOnly: articles.publishedDateOnly,
  isFixture: articles.isFixture,
  publisher: sources.publisherName,
};

/** Real headlines published within the window, from sources that are switched on. */
export async function listFreshHeadlines(
  db: DbOrTx,
  options: { now: Date; freshnessHours: number; limit: number },
): Promise<NewsItem[]> {
  const since = new Date(options.now.getTime() - options.freshnessHours * HOUR_MS);
  return db
    .select(newsColumns)
    .from(articles)
    .innerJoin(sources, eq(sources.id, articles.sourceId))
    .where(
      and(
        eq(articles.isFixture, false),
        eq(sources.isEnabled, true),
        gt(articles.publishedAt, since),
      ),
    )
    .orderBy(desc(articles.publishedAt), articles.id)
    .limit(options.limit);
}

/** The labelled examples a fresh installation shows until a real source is on. */
export async function listDemoArticles(db: DbOrTx, limit: number): Promise<NewsItem[]> {
  return db
    .select(newsColumns)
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
  items: NewsItem[];
}

/** Everything the news panel shows. Examples appear only while no real source is on. */
export async function getNewsOverview(
  db: DbOrTx,
  config: AgoraConfig,
  options: { now: Date; limit: number },
): Promise<NewsOverview> {
  const status = await getReadingStatus(db, config);
  const headlines = await listFreshHeadlines(db, {
    ...options,
    freshnessHours: config.news.featuredFreshnessHours,
  });
  const state = newsState({
    ...status,
    freshHeadlines: headlines.length,
    pollMinutes: config.news.rssPollMinutes,
    now: options.now,
  });
  const items = state === "demo" ? await listDemoArticles(db, options.limit) : headlines;
  return { state, status, items };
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
