import { Fragment } from "react";
import { describeCoverage } from "@/lib/news/explain";
import type { NewsStory, StoryArticle } from "@/lib/queries/stories";
import { PublishedTime } from "./published-time";
import { StoryNote } from "./story-note";

/**
 * The headline of the first article, its publisher and time, and one link to
 * the full text; then the other publishers that write about the same event, and
 * the forum's own note if there is one. Beside a discussion, what has arrived
 * since it began is listed with its headlines.
 */
export function Story({
  story,
  now,
  discussedSince,
}: {
  story: NewsStory;
  now: Date;
  discussedSince?: Date;
}) {
  const { lead } = story;
  const isLater = ({ retrievedAt }: StoryArticle) =>
    discussedSince !== undefined && retrievedAt > discussedSince;
  const later = [lead, ...story.others].filter(isLater);
  // One link per publisher, to its first article.
  const others = story.others.filter(
    (article, index, all) =>
      !isLater(article) &&
      article.publisher !== lead.publisher &&
      all.findIndex((other) => other.publisher === article.publisher) === index,
  );
  return (
    <>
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
      {later.length > 0 && (
        <div className="mt-2">
          <p className="font-medium">Posle otvaranja teme stiglo je i:</p>
          <ul className="mt-1 flex flex-col gap-1">
            {later.map((article) => (
              <li key={article.id}>
                <a
                  href={article.canonicalUrl}
                  rel="noopener noreferrer nofollow"
                  target="_blank"
                >
                  {article.title}
                </a>{" "}
                <span className="text-xs text-text-muted">
                  {article.publisher} · <PublishedTime article={article} now={now} />
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {story.note && (
        <div className="mt-2">
          <StoryNote note={story.note} now={now} />
        </div>
      )}
    </>
  );
}
