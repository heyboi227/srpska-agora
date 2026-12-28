import {
  belgradeDayKey,
  formatBelgradeDate,
  formatBelgradeDateTime,
  formatRelative,
} from "@/lib/time";

const DAY_MS = 86_400_000;

interface Published {
  publishedAt: Date;
  publishedDateOnly?: boolean;
}

/** When an article was published, no more precisely than its publisher says. */
export function PublishedTime({ article, now }: { article: Published; now: Date }) {
  const { publishedAt, publishedDateOnly } = article;
  return (
    <time
      dateTime={publishedDateOnly ? belgradeDayKey(publishedAt) : publishedAt.toISOString()}
      title={`Objavljeno ${
        publishedDateOnly
          ? formatBelgradeDate(publishedAt)
          : formatBelgradeDateTime(publishedAt)
      }`}
    >
      {relative(article, now)}
    </time>
  );
}

function relative({ publishedAt, publishedDateOnly }: Published, now: Date): string {
  if (!publishedDateOnly) {
    // A publisher's clock may run ahead of ours; the future is never "published".
    return formatRelative(publishedAt > now ? now : publishedAt, now);
  }
  const day = belgradeDayKey(publishedAt);
  if (day === belgradeDayKey(now)) return "danas";
  if (day === belgradeDayKey(new Date(now.getTime() - DAY_MS))) return "juče";
  return formatBelgradeDate(publishedAt);
}
