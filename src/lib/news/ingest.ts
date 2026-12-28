import { and, eq, gte, inArray, or } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { articles } from "@/lib/db/schema";
import { belgradeDayKey } from "@/lib/time";
import type { PreparedItem, SkipReason } from "./items";

/**
 * Stores prepared items. One story from one publisher stays one row: it is
 * recognised by the feed's own id, by its link, or, when a publisher posts it
 * again under a new link, by the same words within three days.
 *
 * The publication time only ever moves back. A publisher that re-dates an old
 * story changes `updatedAtSource`, so an old story cannot come back as news.
 */

const REPUBLISHED_WITHIN_MS = 72 * 3_600_000;

type ArticleRow = typeof articles.$inferSelect;

export interface IngestResult {
  added: number;
  changed: number;
  skipped: number;
  reasons: Partial<Record<SkipReason, number>>;
}

export interface IngestTarget {
  sourceId: string;
  language: string;
  now: Date;
  /** Items older than this when first seen are of no use to the forum. */
  maxAgeMs: number;
}

export async function ingestItems(
  tx: DbOrTx,
  items: readonly PreparedItem[],
  target: IngestTarget,
): Promise<IngestResult> {
  const result: IngestResult = { added: 0, changed: 0, skipped: 0, reasons: {} };
  if (items.length === 0) return result;
  const skip = (reason: SkipReason) => {
    result.skipped += 1;
    result.reasons[reason] = (result.reasons[reason] ?? 0) + 1;
  };

  const urls = items.map((item) => item.canonicalUrl);
  const guids = items.flatMap((item) => item.guid ?? []);
  const known = await tx
    .select()
    .from(articles)
    .where(
      or(
        inArray(articles.canonicalUrl, urls),
        and(eq(articles.sourceId, target.sourceId), inArray(articles.guid, guids)),
      ),
    );
  const own = known.filter((row) => row.sourceId === target.sourceId);
  const byGuid = new Map(own.flatMap((row) => (row.guid ? [[row.guid, row] as const] : [])));
  const byUrl = new Map(known.map((row) => [row.canonicalUrl, row]));

  for (const item of items) {
    const byLink = byUrl.get(item.canonicalUrl);
    const existing = (item.guid ? byGuid.get(item.guid) : undefined) ?? byLink;
    if (existing) {
      // Another registered feed of the same site already brought this link.
      if (existing.sourceId !== target.sourceId) {
        skip("duplicate");
        continue;
      }
      const linkIsFree = !byLink || byLink.id === existing.id;
      const changes = changesTo(existing, item, target.now, linkIsFree);
      if (!changes) continue;
      await tx.update(articles).set(changes).where(eq(articles.id, existing.id));
      result.changed += 1;
      continue;
    }
    if (target.now.getTime() - item.publishedAt.getTime() > target.maxAgeMs) {
      skip("too_old");
      continue;
    }
    if (await isRepublished(tx, item, target.sourceId)) {
      skip("duplicate");
      continue;
    }
    const inserted = await tx
      .insert(articles)
      .values({
        sourceId: target.sourceId,
        canonicalUrl: item.canonicalUrl,
        guid: item.guid,
        title: item.title,
        excerpt: item.excerpt,
        originCredit: item.originCredit,
        categories: item.categories,
        language: target.language,
        publishedAt: item.publishedAt,
        publishedDateOnly: item.publishedDateOnly,
        updatedAtSource: item.updatedAt,
        retrievedAt: target.now,
        createdAt: target.now,
        isFixture: false,
        contentHash: item.contentHash,
      })
      .onConflictDoNothing()
      .returning({ id: articles.id });
    if (inserted.length > 0) result.added += 1;
    else skip("duplicate");
  }
  return result;
}

/** The columns an already known story needs changed, or null when nothing differs. */
function changesTo(
  row: ArticleRow,
  item: PreparedItem,
  now: Date,
  linkIsFree: boolean,
): Partial<ArticleRow> | null {
  const changes: Partial<ArticleRow> = {};
  if (item.canonicalUrl !== row.canonicalUrl && linkIsFree) {
    changes.canonicalUrl = item.canonicalUrl;
  }
  if (item.contentHash !== row.contentHash) {
    changes.title = item.title;
    changes.excerpt = item.excerpt;
    changes.contentHash = item.contentHash;
    changes.contentChangedAt = now;
  }
  // A bare day says less than a time on the same day, so it never replaces one.
  const lessPrecise =
    item.publishedDateOnly &&
    !row.publishedDateOnly &&
    belgradeDayKey(item.publishedAt) === belgradeDayKey(row.publishedAt);
  if (item.publishedAt < row.publishedAt && !lessPrecise) {
    changes.publishedAt = item.publishedAt;
    changes.publishedDateOnly = item.publishedDateOnly;
  }
  const redated = item.publishedAt > row.publishedAt ? item.publishedAt : null;
  const latestUpdate = [row.updatedAtSource, item.updatedAt, redated]
    .filter((date) => date !== null)
    .reduce<Date | null>((latest, date) => (latest && latest >= date ? latest : date), null);
  if (latestUpdate && latestUpdate.getTime() !== row.updatedAtSource?.getTime()) {
    changes.updatedAtSource = latestUpdate;
  }
  return Object.keys(changes).length > 0 ? changes : null;
}

async function isRepublished(
  tx: DbOrTx,
  item: PreparedItem,
  sourceId: string,
): Promise<boolean> {
  const [twin] = await tx
    .select({ id: articles.id })
    .from(articles)
    .where(
      and(
        eq(articles.sourceId, sourceId),
        eq(articles.contentHash, item.contentHash),
        gte(articles.publishedAt, new Date(item.publishedAt.getTime() - REPUBLISHED_WITHIN_MS)),
      ),
    )
    .limit(1);
  return twin !== undefined;
}
