import { and, asc, eq, isNull, lte, or, sql } from "drizzle-orm";
import type { Clock } from "@/lib/clock";
import type { AgoraConfig } from "@/lib/config/schema";
import type { Db } from "@/lib/db/client";
import { feedReads, sources } from "@/lib/db/schema";
import { FeedError, type FeedErrorCode } from "./errors";
import { decodeFeed, parseFeed, type ParsedFeed } from "./feed";
import { fetchFromPublisher, type FetchResponse, type Network } from "./fetch";
import { ingestItems } from "./ingest";
import { prepareItems, type PreparedFeed } from "./items";
import { readingObstacle, type SourceRow } from "./registry";
import { checkRobots } from "./robots";
import { groupArticles } from "./stories";
import { publisherDomain } from "./url";

/**
 * Reads the feeds that are due, one after another. Every read, good or bad,
 * leaves a `feed_reads` row and updates the source's state, so the
 * administrator sees each failure and the public pages can say honestly when
 * the news was last read. A failing feed is retried less and less often.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How often the worker looks for feeds that are due. */
export const READING_SCHEDULE = "*/5 * * * *";
/** A read planned within the next minute counts as due, so a tick that runs early is not wasted. */
const DUE_TOLERANCE_MS = MINUTE;
const LONGEST_WAIT_MS = 6 * HOUR;
/** No server answered. A longer wait would spare nobody, and the fault may be our own connection. */
const NOT_REACHED: ReadonlySet<FeedErrorCode> = new Set(["dns", "network"]);
const LONGEST_WAIT_NOT_REACHED_MS = HOUR;
const ROBOTS_VALID_MS = DAY;
/** How long an earlier "allowed" still counts while robots.txt does not answer. */
const ROBOTS_GRACE_MS = 30 * DAY;
/** The worker's job expires after five minutes; no new read starts after this long. */
const ROUND_BUDGET_MS = 200_000;
const FEED_ACCEPT =
  "application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.9, */*;q=0.1";

export interface ReaderDeps {
  db: Db;
  config: AgoraConfig;
  clock: Clock;
  userAgent: string;
  /** Replaced in tests; the public internet otherwise. */
  network?: Network;
}

export interface FeedReadReport {
  source: string;
  outcome: "read" | "unchanged" | "failed";
  added: number;
  changed: number;
  skipped: number;
  rejected: number;
  code: FeedErrorCode | null;
}

export async function listDueSources(db: Db, now: Date): Promise<SourceRow[]> {
  const rows = await db
    .select()
    .from(sources)
    .where(
      and(
        eq(sources.isEnabled, true),
        or(
          isNull(sources.nextFetchAt),
          lte(sources.nextFetchAt, new Date(now.getTime() + DUE_TOLERANCE_MS)),
        ),
      ),
    )
    .orderBy(sql`${sources.nextFetchAt} asc nulls first`, asc(sources.slug));
  return rows.filter((row) => readingObstacle(row) === null);
}

export async function readDueFeeds(deps: ReaderDeps): Promise<FeedReadReport[]> {
  if (!deps.config.news.readFeeds) return [];
  const started = performance.now();
  const reports: FeedReadReport[] = [];
  for (const source of await listDueSources(deps.db, deps.clock.now())) {
    if (performance.now() - started > ROUND_BUDGET_MS) break;
    reports.push(await readSource(source, deps));
  }
  return reports;
}

/** The shortest time between two successful reads of one source. */
export function readIntervalMs(source: Pick<SourceRow, "fetchPolicy">, config: AgoraConfig) {
  return Math.max(source.fetchPolicy.intervalMinutes, config.news.rssPollMinutes) * MINUTE;
}

/** Twice the wait before, up to a limit, unless the publisher asks for longer. */
export function waitAfterFailure(
  { code, retryAfterMs = 0 }: Pick<FeedError, "code" | "retryAfterMs">,
  { intervalMs, previousMs }: { intervalMs: number; previousMs: number | null },
): number {
  const longest = NOT_REACHED.has(code) ? LONGEST_WAIT_NOT_REACHED_MS : LONGEST_WAIT_MS;
  const doubled = previousMs === null ? intervalMs : previousMs * 2;
  return Math.max(Math.min(doubled, longest), intervalMs, retryAfterMs);
}

/** How long the reader waited after the last read, if that one failed. */
function previousWaitMs(source: SourceRow): number | null {
  const { consecutiveFailures, lastAttemptAt, nextFetchAt } = source;
  if (consecutiveFailures === 0 || !lastAttemptAt || !nextFetchAt) return null;
  return nextFetchAt.getTime() - lastAttemptAt.getTime();
}

interface RobotsState {
  robotsCheckedAt: Date | null;
  robotsAllowed: boolean | null;
}

/** Applies robots.txt, asking for the file at most once a day. Updates `state` in place. */
async function obeyRobots(
  source: SourceRow,
  state: RobotsState,
  now: Date,
  deps: Pick<ReaderDeps, "userAgent" | "network">,
): Promise<void> {
  const age = state.robotsCheckedAt ? now.getTime() - state.robotsCheckedAt.getTime() : null;
  if (state.robotsAllowed === null || age === null || age >= ROBOTS_VALID_MS) {
    try {
      const verdict = await checkRobots(target(source, deps.userAgent), deps.network);
      state.robotsCheckedAt = now;
      state.robotsAllowed = verdict.allowed;
    } catch (error) {
      const recentlyAllowed =
        state.robotsAllowed === true && age !== null && age < ROBOTS_GRACE_MS;
      if (!recentlyAllowed) throw error;
    }
  }
  if (state.robotsAllowed === false) {
    throw new FeedError("robots_disallowed", "robots.txt forbids reading this address", {
      retryAfterMs: ROBOTS_VALID_MS,
    });
  }
}

function target(source: SourceRow, userAgent: string) {
  if (!source.feedUrl) throw new FeedError("blocked_url", "the source has no feed address");
  return { url: source.feedUrl, domain: publisherDomain(source.websiteUrl), userAgent };
}

/** Parses an answer and keeps the usable items; a feed of nothing but broken ones is a failure. */
function understand(
  response: FetchResponse,
  source: SourceRow,
  now: Date,
): { feed: ParsedFeed; prepared: PreparedFeed } {
  const feed = parseFeed(decodeFeed(response.body, response.contentType));
  if (feed.items.length === 0) throw new FeedError("empty_feed", "the feed has no items");
  const prepared = prepareItems(feed, {
    websiteUrl: source.websiteUrl,
    policy: source.fetchPolicy,
    now,
  });
  const { rejected, reasons, seen } = prepared;
  if (prepared.items.length === 0 && rejected > 0) {
    throw new FeedError(
      (reasons.bad_encoding ?? 0) * 2 > rejected ? "bad_encoding" : "no_usable_items",
      `none of ${seen} items is usable: ${JSON.stringify(reasons)}`,
    );
  }
  return { feed, prepared };
}

const asFeedError = (error: unknown): FeedError =>
  error instanceof FeedError
    ? error
    : new FeedError("internal", error instanceof Error ? error.message : String(error));

export async function readSource(source: SourceRow, deps: ReaderDeps): Promise<FeedReadReport> {
  const { db, config, clock } = deps;
  const startedAt = clock.now();
  const timer = performance.now();
  const durationMs = () => Math.round(performance.now() - timer);
  const robots: RobotsState = {
    robotsCheckedAt: source.robotsCheckedAt,
    robotsAllowed: source.robotsAllowed,
  };
  const interval = readIntervalMs(source, config);
  // The feed address may have changed in the meantime; this state belongs to the old one.
  const sameFeed = and(eq(sources.id, source.id), eq(sources.feedUrl, source.feedUrl ?? ""));

  try {
    await obeyRobots(source, robots, startedAt, deps);
    const response = await fetchFromPublisher(
      {
        ...target(source, deps.userAgent),
        accept: FEED_ACCEPT,
        etag: source.feedEtag,
        lastModified: source.feedLastModified,
      },
      deps.network,
    );
    const prepared =
      response.status === 200 ? understand(response, source, startedAt).prepared : null;

    return await db.transaction(async (tx) => {
      const maxAgeMs = config.news.candidateFreshnessHours * HOUR;
      const stored = await ingestItems(tx, prepared?.items ?? [], {
        sourceId: source.id,
        language: source.language,
        now: startedAt,
        maxAgeMs,
      });
      await groupArticles(tx, { now: startedAt, maxAgeMs });
      // An item dated in the future becomes usable without the feed changing,
      // so the next read must not be answered with "nothing new".
      const waiting = (prepared?.reasons.future_date ?? 0) > 0;
      await tx
        .update(sources)
        .set({
          ...robots,
          lastAttemptAt: startedAt,
          lastSuccessfulFetchAt: startedAt,
          nextFetchAt: new Date(startedAt.getTime() + interval),
          consecutiveFailures: 0,
          lastErrorCode: null,
          lastError: null,
          feedEtag: waiting ? null : response.etag,
          feedLastModified: waiting ? null : response.lastModified,
        })
        .where(sameFeed);
      const skipped = (prepared?.skipped ?? 0) + stored.skipped;
      const report: FeedReadReport = {
        source: source.slug,
        outcome: prepared ? "read" : "unchanged",
        added: stored.added,
        changed: stored.changed,
        skipped,
        rejected: prepared?.rejected ?? 0,
        code: null,
      };
      await tx.insert(feedReads).values({
        sourceId: source.id,
        startedAt,
        durationMs: durationMs(),
        outcome: report.outcome,
        httpStatus: response.status,
        bytes: response.body.length,
        itemsSeen: prepared?.seen ?? 0,
        itemsNew: stored.added,
        itemsChanged: stored.changed,
        itemsSkipped: skipped,
        itemsRejected: report.rejected,
        reasons: { ...prepared?.reasons, ...stored.reasons },
        newestItemAt: prepared?.newestItemAt ?? null,
      });
      return report;
    });
  } catch (error) {
    const failure = asFeedError(error);
    const wait = waitAfterFailure(failure, {
      intervalMs: interval,
      previousMs: previousWaitMs(source),
    });
    await db.transaction(async (tx) => {
      await tx
        .update(sources)
        .set({
          ...robots,
          lastAttemptAt: startedAt,
          nextFetchAt: new Date(startedAt.getTime() + wait),
          consecutiveFailures: source.consecutiveFailures + 1,
          lastErrorCode: failure.code,
          lastError: failure.message.slice(0, 500),
        })
        .where(sameFeed);
      await tx.insert(feedReads).values({
        sourceId: source.id,
        startedAt,
        durationMs: durationMs(),
        outcome: "failed",
        httpStatus: failure.httpStatus ?? null,
        errorCode: failure.code,
        error: failure.message.slice(0, 500),
      });
    });
    return {
      source: source.slug,
      outcome: "failed",
      added: 0,
      changed: 0,
      skipped: 0,
      rejected: 0,
      code: failure.code,
    };
  }
}

export type FeedInspection =
  | {
      ok: true;
      durationMs: number;
      bytes: number;
      format: ParsedFeed["format"];
      xmlErrors: number;
      /** The robots.txt line that allowed the read; null when no line applied. */
      robotsRule: string | null;
      seen: number;
      usable: number;
      reasons: PreparedFeed["reasons"];
      newestItemAt: Date | null;
      samples: { title: string; url: string; publishedAt: Date; dateOnly: boolean }[];
    }
  | { ok: false; code: FeedErrorCode; detail: string };

/** One read for the administrator's eyes only: nothing is stored, no state changes. */
export async function inspectFeed(
  source: SourceRow,
  deps: Pick<ReaderDeps, "userAgent" | "network"> & { now: Date },
): Promise<FeedInspection> {
  const timer = performance.now();
  try {
    const address = target(source, deps.userAgent);
    const robots = await checkRobots(address, deps.network);
    if (!robots.allowed) {
      throw new FeedError("robots_disallowed", `robots.txt: ${robots.rule}`);
    }
    const response = await fetchFromPublisher(
      { ...address, accept: FEED_ACCEPT },
      deps.network,
    );
    const { feed, prepared } = understand(response, source, deps.now);
    return {
      ok: true,
      durationMs: Math.round(performance.now() - timer),
      bytes: response.body.length,
      format: feed.format,
      xmlErrors: feed.xmlErrors,
      robotsRule: robots.rule,
      seen: prepared.seen,
      usable: prepared.items.length,
      reasons: prepared.reasons,
      newestItemAt: prepared.newestItemAt,
      samples: prepared.items.slice(0, 5).map((item) => ({
        title: item.title,
        url: item.canonicalUrl,
        publishedAt: item.publishedAt,
        dateOnly: item.publishedDateOnly,
      })),
    };
  } catch (error) {
    const failure = asFeedError(error);
    return { ok: false, code: failure.code, detail: failure.message.slice(0, 500) };
  }
}
