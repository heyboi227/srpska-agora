import Link from "next/link";
import { newsNotice } from "@/lib/news/panel";
import type { DemoArticle, NewsOverview } from "@/lib/queries/sources";
import type { NewsStory } from "@/lib/queries/stories";
import { formatBelgradeDateTime } from "@/lib/time";
import { pluralSr } from "@/lib/utils";
import { PublishedTime } from "./published-time";
import { Story } from "./story";
import { Badge } from "./ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";

/**
 * The current-news area. It never invents freshness: real stories appear only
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
        {(news.stories.length > 0 || news.examples.length > 0) && (
          <ul className="flex flex-col gap-3">
            {news.stories.map((story) => (
              <li key={story.id} className="text-sm">
                <Story story={story} now={now} />
                <Discussion thread={story.thread} />
              </li>
            ))}
            {news.examples.map((article) => (
              <Example key={article.id} article={article} now={now} />
            ))}
          </ul>
        )}
        <Link href="/izvori" className="text-sm">
          Odakle dolaze vesti →
        </Link>
      </CardContent>
    </Card>
  );
}

/** The discussion about a story, as long as readers can open it. */
function Discussion({ thread }: { thread: NewsStory["thread"] }) {
  if (thread?.status !== "published") return null;
  return (
    <p className="mt-1.5 text-xs text-text-muted">
      Na forumu: <Link href={`/t/${thread.id}`}>{thread.title}</Link> (
      {pluralSr(thread.commentCount, "komentar", "komentara", "komentara")})
    </p>
  );
}

function Example({ article, now }: { article: DemoArticle; now: Date }) {
  return (
    <li className="text-sm">
      <div className="flex flex-wrap items-center gap-1 text-xs text-text-muted">
        <span className="font-medium text-text">{article.publisher}</span>
        <Badge variant="warn">fikstura</Badge>
        <span aria-hidden>·</span>
        <PublishedTime article={article} now={now} />
      </div>
      <a
        href={article.canonicalUrl}
        rel="noopener noreferrer nofollow"
        target="_blank"
        className="font-medium"
      >
        {article.title}
      </a>
      <p className="mt-0.5 line-clamp-3 text-text-muted">{article.summary}</p>
    </li>
  );
}
