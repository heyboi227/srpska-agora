import { belgradeDayKey, belgradeWallTime } from "@/lib/time";

/**
 * Publication dates as feeds write them. Only complete, valid dates are
 * accepted: a guess would make an old story look new. Times without a zone are
 * read as Belgrade time, because every registered publisher works there.
 */

export interface FeedDate {
  at: Date;
  /** Only the day is known; `at` is its first minute in Belgrade. */
  dateOnly: boolean;
}

/** ISO time of a publication, or only its day when the publisher gives no more than that. */
export function publicationTime(article: {
  publishedAt: Date;
  publishedDateOnly: boolean;
}): string {
  return article.publishedDateOnly
    ? belgradeDayKey(article.publishedAt)
    : article.publishedAt.toISOString();
}

const MONTHS = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
];

/** Named zones in minutes from UTC: the ones RFC 822 defines and the Central European pair. */
const ZONES: Record<string, number> = {
  gmt: 0,
  ut: 0,
  utc: 0,
  z: 0,
  cet: 60,
  cest: 120,
  est: -300,
  edt: -240,
  cst: -360,
  cdt: -300,
  mst: -420,
  mdt: -360,
  pst: -480,
  pdt: -420,
};

/** The weekday is skipped, in any language: the date decides, and publishers get it wrong. */
const RFC_822 =
  /^(?:\p{L}{2,11}\.?,?\s+)?(\d{1,2})\s+([a-z]{3})[a-z]*\.?\s+(\d{4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*([+-]\d{4}|[a-z]{1,5}))?$/iu;

const ISO_8601 =
  /^(\d{4})-(\d{2})-(\d{2})(?:[t ](\d{2}):(\d{2})(?::(\d{2})(?:[.,]\d{1,9})?)?\s*(z|[+-]\d{2}:?\d{2})?)?$/i;

const LINK_DAY = /(?:^|\/)(\d{4})(\d{2})(\d{2})(?=[-_/.]|$)/;

function offsetMinutes(zone: string): number | null {
  const numeric = /^([+-])(\d{2}):?(\d{2})$/.exec(zone);
  if (numeric) {
    const minutes = Number(numeric[2]) * 60 + Number(numeric[3]);
    if (minutes > 14 * 60 || Number(numeric[3]) > 59) return null;
    return numeric[1] === "-" ? -minutes : minutes;
  }
  return ZONES[zone.toLowerCase()] ?? null;
}

function build(
  [year, month, day, hour, minute, second]: [number, number, number, number, number, number],
  zone: string | undefined,
): Date | null {
  // A leap second ("23:59:60") is legal; Date has no room for it.
  if (hour > 23 || minute > 59 || second > 60) return null;
  const wall = new Date(Date.UTC(year, month - 1, day, hour, minute, Math.min(second, 59)));
  if (wall.getUTCMonth() !== month - 1 || wall.getUTCDate() !== day || year < 2000) return null;
  if (!zone) return belgradeWallTime(year, month, day, hour, minute, wall.getUTCSeconds());
  const offset = offsetMinutes(zone);
  return offset === null ? null : new Date(wall.getTime() - offset * 60_000);
}

/** Parses an RSS (RFC 822) or Atom (ISO 8601) date; null when it is missing, partial or impossible. */
export function parseFeedDate(raw: string): FeedDate | null {
  const text = raw.trim().replace(/\s+/g, " ");
  if (text.length === 0 || text.length > 60) return null;

  const rfc = RFC_822.exec(text);
  if (rfc) {
    const month = MONTHS.indexOf((rfc[2] ?? "").toLowerCase()) + 1;
    if (month === 0) return null;
    const at = build(
      [
        Number(rfc[3]),
        month,
        Number(rfc[1]),
        Number(rfc[4]),
        Number(rfc[5]),
        Number(rfc[6] ?? 0),
      ],
      rfc[7],
    );
    return at && { at, dateOnly: false };
  }

  const iso = ISO_8601.exec(text);
  if (iso) {
    const dateOnly = iso[4] === undefined;
    const at = build(
      [
        Number(iso[1]),
        Number(iso[2]),
        Number(iso[3]),
        Number(iso[4] ?? 0),
        Number(iso[5] ?? 0),
        Number(iso[6] ?? 0),
      ],
      iso[7],
    );
    return at && { at, dateOnly };
  }
  return null;
}

/** The day a link carries as YYYYMMDD ("/vesti/20261225-cene/"), or null. */
export function parseLinkDate(link: string): FeedDate | null {
  if (!URL.canParse(link)) return null;
  const match = LINK_DAY.exec(new URL(link).pathname);
  if (!match) return null;
  const at = build([Number(match[1]), Number(match[2]), Number(match[3]), 0, 0, 0], undefined);
  return at && { at, dateOnly: true };
}
