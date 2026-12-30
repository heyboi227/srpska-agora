import Link from "next/link";
import { Fragment } from "react";
import { describeCoverage } from "@/lib/news/explain";
import { newsNotice } from "@/lib/news/panel";
import type { DemoArticle, NewsOverview } from "@/lib/queries/sources";
import type { NewsStory } from "@/lib/queries/stories";
import { formatBelgradeDateTime } from "@/lib/time";
import { PublishedTime } from "./published-time";
import { StoryNote } from "./story-note";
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
              <Story key={story.id} story={story} now={now} />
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

/**
 * The headline of the first article, its publisher and time, and one link to
 * the full text; then the other publishers that write about the same event, and
 * the forum's own note if there is one.
 */
function Story({ story, now }: { story: NewsStory; now: Date }) {
  const { lead } = story;
  // One link per publisher, to its first article.
  const others = story.others.filter(
    (article, index, all) =>
      article.publisher !== lead.publisher &&
      all.findIndex((other) => other.publisher === article.publisher) === index,
  );
  return (
    <li className="text-sm">
      <a
        href={lead.canonicalUrl}
        rel="noopener noreferrer nofollow"
        target="_blank"
        className="group block no-underline hover:no-underline"
      >
        <span className="font-medium group-hover:underline">{lead.title}</span>
        <span className="mt-0.5 block text-xs text-text-muted">
          <span className="font-medium text-text">{lead.publisher}</span>
          <span aria-hidden> · </span>
          <PublishedTime article={lead} now={now} />
          <span aria-hidden> · </span>
          <span>{describeCoverage(story)}</span>
        </span>
        <span className="block text-xs underline">
          Ceo tekst na {new URL(lead.canonicalUrl).hostname.replace(/^www\./, "")}
        </span>
      </a>
      {others.length > 0 && (
        <p className="mt-0.5 text-xs text-text-muted">
          O istom događaju:{" "}
          {others.map((article, index) => (
            <Fragment key={article.id}>
              {index > 0 && ", "}
              <a
                href={article.canonicalUrl}
                title={article.title}
                rel="noopener noreferrer nofollow"
                target="_blank"
              >
                {article.publisher}
              </a>
            </Fragment>
          ))}
        </p>
      )}
      {story.note && (
        <div className="mt-1.5">
          <StoryNote note={story.note} now={now} />
        </div>
      )}
    </li>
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
