import Link from "next/link";
import { newsNotice } from "@/lib/news/panel";
import type { NewsItem, NewsOverview } from "@/lib/queries/sources";
import {
  belgradeDayKey,
  formatBelgradeDate,
  formatBelgradeDateTime,
  formatRelative,
} from "@/lib/time";
import { Badge } from "./ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";

const DAY_MS = 86_400_000;

/**
 * The current-news area. It never invents freshness: real headlines appear only
 * while they are fresh, a problem with reading is said out loud, and until a
 * real source is on, the examples are labelled as examples.
 */
export function NewsPanel({
  news,
  freshnessHours,
  now,
}: {
  news: NewsOverview;
  freshnessHours: number;
  now: Date;
}) {
  const notice = newsNotice(news.state, freshnessHours);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Vesti</CardTitle>
        <p className="text-xs text-text-muted">
          Poslednje uspešno čitanje uključenih izvora:{" "}
          {news.status.lastSuccessAt ? (
            <time dateTime={news.status.lastSuccessAt.toISOString()}>
              {formatBelgradeDateTime(news.status.lastSuccessAt)}
            </time>
          ) : (
            <span>još nijedno</span>
          )}
        </p>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {notice && (
          <p className="rounded-md border border-warn/40 bg-surface-muted px-3 py-2 text-sm text-text">
            {notice}
          </p>
        )}
        {news.items.length > 0 && (
          <ul className="flex flex-col gap-3">
            {news.items.map((item) =>
              item.isFixture ? (
                <DemoArticle key={item.id} item={item} now={now} />
              ) : (
                <Headline key={item.id} item={item} now={now} />
              ),
            )}
          </ul>
        )}
        <Link href="/izvori" className="text-sm">
          Odakle dolaze vesti →
        </Link>
      </CardContent>
    </Card>
  );
}

/** Headline, publisher and time, then the way to the full text: one link to the publisher. */
function Headline({ item, now }: { item: NewsItem; now: Date }) {
  return (
    <li className="text-sm">
      <a
        href={item.canonicalUrl}
        rel="noopener noreferrer nofollow"
        target="_blank"
        className="group block no-underline hover:no-underline"
      >
        <span className="font-medium group-hover:underline">{item.title}</span>
        <span className="mt-0.5 block text-xs text-text-muted">
          <span className="font-medium text-text">{item.publisher}</span>
          <span aria-hidden> · </span>
          <time
            dateTime={
              item.publishedDateOnly
                ? belgradeDayKey(item.publishedAt)
                : item.publishedAt.toISOString()
            }
            title={`Objavljeno ${publishedLong(item)}`}
          >
            {publishedShort(item, now)}
          </time>
        </span>
        <span className="block text-xs underline">
          Ceo tekst na {new URL(item.canonicalUrl).hostname.replace(/^www\./, "")}
        </span>
      </a>
    </li>
  );
}

function DemoArticle({ item, now }: { item: NewsItem; now: Date }) {
  return (
    <li className="text-sm">
      <div className="flex flex-wrap items-center gap-1 text-xs text-text-muted">
        <span className="font-medium text-text">{item.publisher}</span>
        <Badge variant="warn">fikstura</Badge>
        <span aria-hidden>·</span>
        <time
          dateTime={item.publishedAt.toISOString()}
          title={`Objavljeno ${publishedLong(item)}`}
        >
          {publishedShort(item, now)}
        </time>
      </div>
      <a
        href={item.canonicalUrl}
        rel="noopener noreferrer nofollow"
        target="_blank"
        className="font-medium"
      >
        {item.title}
      </a>
      <p className="mt-0.5 line-clamp-3 text-text-muted">{item.summary}</p>
    </li>
  );
}

function publishedLong(item: NewsItem): string {
  return item.publishedDateOnly
    ? formatBelgradeDate(item.publishedAt)
    : formatBelgradeDateTime(item.publishedAt);
}

function publishedShort(item: NewsItem, now: Date): string {
  if (!item.publishedDateOnly) {
    // A publisher's clock may run ahead of ours; the future is never "published".
    return formatRelative(item.publishedAt > now ? now : item.publishedAt, now);
  }
  const day = belgradeDayKey(item.publishedAt);
  if (day === belgradeDayKey(now)) return "danas";
  if (day === belgradeDayKey(new Date(now.getTime() - DAY_MS))) return "juče";
  return formatBelgradeDate(item.publishedAt);
}
