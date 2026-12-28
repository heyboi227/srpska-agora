import { createHash } from "node:crypto";
import type { FetchPolicy } from "@/lib/db/schema";
import { assessSerbian, type LanguageOutcome } from "@/lib/serbian/detect";
import { findEncodingIssues } from "@/lib/serbian/script";
import { parseFeedDate, parseLinkDate, type FeedDate } from "./dates";
import type { ParsedFeed, RawFeedItem } from "./feed";
import { toExcerpt, toPlainText } from "./text";
import { canonicalArticleUrl } from "./url";

/**
 * Decides which feed items the forum can use. An item needs a real publication
 * date, a link on the publisher's own site and a readable Serbian headline.
 * Whatever is left out is counted by reason, so a feed that changed its format
 * shows up in the admin area instead of failing quietly.
 */

export type RejectReason = "no_date" | "future_date" | "bad_link" | "bad_title" | "language";
export type SkipReason = "repeated" | "over_limit" | "too_old" | "duplicate";

export interface PreparedItem {
  canonicalUrl: string;
  guid: string | null;
  title: string;
  excerpt: string;
  originCredit: string | null;
  categories: string[];
  publishedAt: Date;
  publishedDateOnly: boolean;
  /** A later change the publisher dates itself. */
  updatedAt: Date | null;
  contentHash: string;
}

export interface PreparedFeed {
  seen: number;
  /** Newest first. */
  items: PreparedItem[];
  rejected: number;
  skipped: number;
  reasons: Partial<Record<RejectReason | SkipReason, number>>;
  newestItemAt: Date | null;
}

export interface ItemRules {
  websiteUrl: string;
  policy: FetchPolicy;
  now: Date;
}

export const MAX_EXCERPT_CHARS = 400;
/** A publisher's clock may run a little ahead of ours. */
const CLOCK_TOLERANCE_MS = 15 * 60_000;
const MIN_TITLE_CHARS = 5;
const MAX_TITLE_CHARS = 300;
const MAX_GUID_CHARS = 500;
const MAX_CREDIT_CHARS = 160;
const MAX_CATEGORIES = 10;
const MAX_CATEGORY_CHARS = 60;

/** Doubtful headlines stay: the publisher is Serbian, and headlines are short. */
const FOREIGN: ReadonlySet<LanguageOutcome> = new Set([
  "english",
  "foreign_alphabet",
  "other_language_markers",
]);

/** Same words mean the same content, whatever the case, spacing or quotation marks. */
export function hashContent(title: string, excerpt: string): string {
  const words = `${title}\n${excerpt}`.toLowerCase().match(/[\p{L}\p{N}\n]+/gu) ?? [];
  return createHash("sha256").update(words.join(" ")).digest("hex");
}

function publicationDate(raw: RawFeedItem, link: string, policy: FetchPolicy): FeedDate | null {
  if (policy.dateSource === "link") return parseLinkDate(link);
  // Atom's `updated` is required and `published` is not, so it serves as the fallback.
  return parseFeedDate(raw.published) ?? parseFeedDate(raw.updated);
}

function prepareItem(raw: RawFeedItem, rules: ItemRules): PreparedItem | RejectReason {
  const canonicalUrl = canonicalArticleUrl(
    raw.link || (raw.guidIsLink ? raw.guid : ""),
    rules.websiteUrl,
  );
  if (!canonicalUrl) return "bad_link";

  const date = publicationDate(raw, canonicalUrl, rules.policy);
  if (!date) return "no_date";
  const latest = rules.now.getTime() + CLOCK_TOLERANCE_MS;
  if (date.at.getTime() > latest) return "future_date";

  const title = toPlainText(raw.title);
  if (
    title.length < MIN_TITLE_CHARS ||
    title.length > MAX_TITLE_CHARS ||
    !/\p{L}/u.test(title) ||
    findEncodingIssues(title).length > 0
  ) {
    return "bad_title";
  }
  const excerpt = toExcerpt(raw.description, MAX_EXCERPT_CHARS);
  // Judged together: a headline alone is short, and it may quote an English film title.
  if (FOREIGN.has(assessSerbian(`${title}. ${excerpt}`).outcome)) return "language";

  const updated = parseFeedDate(raw.updated);
  const guid = toPlainText(raw.guid);
  const credit = toPlainText(raw.creator).slice(0, MAX_CREDIT_CHARS).trim();
  const categories = raw.categories
    .map((name) => toPlainText(name))
    .filter((name) => name.length > 0 && name.length <= MAX_CATEGORY_CHARS);
  return {
    canonicalUrl,
    guid: guid.length > 0 && guid.length <= MAX_GUID_CHARS ? guid : null,
    title,
    excerpt,
    originCredit: credit || null,
    categories: [...new Set(categories)].slice(0, MAX_CATEGORIES),
    publishedAt: date.at,
    publishedDateOnly: date.dateOnly,
    updatedAt:
      updated && updated.at > date.at && updated.at.getTime() <= latest ? updated.at : null,
    contentHash: hashContent(title, excerpt),
  };
}

export function prepareItems(feed: ParsedFeed, rules: ItemRules): PreparedFeed {
  const reasons: PreparedFeed["reasons"] = {};
  const count = (reason: RejectReason | SkipReason, by = 1) => {
    reasons[reason] = (reasons[reason] ?? 0) + by;
  };
  let rejected = 0;
  let skipped = 0;
  const items: PreparedItem[] = [];
  const known = new Set<string>();
  for (const raw of feed.items) {
    const item = prepareItem(raw, rules);
    if (typeof item === "string") {
      rejected += 1;
      count(item);
      continue;
    }
    const keys = [item.canonicalUrl, ...(item.guid ? [`guid ${item.guid}`] : [])];
    if (keys.some((key) => known.has(key))) {
      skipped += 1;
      count("repeated");
      continue;
    }
    for (const key of keys) known.add(key);
    items.push(item);
  }
  // Feeds are not always in date order, so the cap applies to the newest items.
  items.sort((a, b) => b.publishedAt.getTime() - a.publishedAt.getTime());
  const newestItemAt = items[0]?.publishedAt ?? null;
  const overLimit = items.length - rules.policy.maxItemsPerFetch;
  if (overLimit > 0) {
    items.length = rules.policy.maxItemsPerFetch;
    skipped += overLimit;
    count("over_limit", overLimit);
  }
  return { seen: feed.items.length, items, rejected, skipped, reasons, newestItemAt };
}
