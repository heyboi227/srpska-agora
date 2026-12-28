import { and, gt, isNotNull, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { stories } from "@/lib/db/schema";
import {
  noteState,
  type ArticleRecord,
  type NoteState,
  type StoryRecord,
  type StoryThread,
} from "@/lib/news/note-state";
import { countIndependentSources } from "@/lib/news/origins";
import { loadStories } from "@/lib/news/story-records";

/** A story's place on the administrator's page, which lists the latest ones. */
export const storyAnchor = (storyId: string) => `vest-${storyId}`;
export const storyHref = (storyId: string) => `/admin/vesti#${storyAnchor(storyId)}`;

export interface StoryArticle {
  id: string;
  title: string;
  canonicalUrl: string;
  publishedAt: Date;
  publishedDateOnly: boolean;
  publisher: string;
  /** Whom the publisher credits: an agency, another publisher, an author. */
  originCredit: string | null;
}

/** The forum's own note, as readers see it. */
export interface StoryNote {
  points: { text: string; publishers: string[] }[];
  unclear: string | null;
  writtenAt: Date;
  /** A publisher changed a text after the note was written. */
  textsChanged: boolean;
}

export interface NewsStory {
  id: string;
  firstPublishedAt: Date;
  hiddenAt: Date | null;
  /** The first article; its headline stands for the story. */
  lead: StoryArticle;
  /** The other articles, oldest first. */
  others: StoryArticle[];
  publishers: number;
  independentSources: number;
  thread: StoryThread | null;
  /** null when there is none to show; `noteState` tells the administrator why. */
  note: StoryNote | null;
  noteState: NoteState;
}

/** Stories first published after `since`, newest first, without the publishers' texts. */
export async function listStories(
  db: DbOrTx,
  { since, hidden }: { since: Date; hidden: boolean },
): Promise<NewsStory[]> {
  const records = await loadStories(
    db,
    and(
      gt(stories.firstPublishedAt, since),
      hidden ? isNotNull(stories.hiddenAt) : isNull(stories.hiddenAt),
    ),
  );
  return records.map(toNewsStory);
}

function toStoryArticle(article: ArticleRecord): StoryArticle {
  const { id, title, canonicalUrl, publishedAt, publishedDateOnly, publisher, originCredit } =
    article;
  return {
    id,
    title,
    canonicalUrl,
    publishedAt,
    publishedDateOnly,
    publisher,
    originCredit,
  };
}

function toStoryNote(state: NoteState, articles: readonly ArticleRecord[]): StoryNote | null {
  if (state.kind !== "shown") return null;
  const publisherOf = new Map(articles.map(({ id, publisher }) => [id, publisher]));
  return {
    points: state.note.points.map(({ text, articleIds }) => ({
      text,
      publishers: [...new Set(articleIds.flatMap((id) => publisherOf.get(id) ?? []))],
    })),
    unclear: state.note.unclear,
    writtenAt: state.note.createdAt,
    textsChanged: state.textsChanged,
  };
}

export function toNewsStory(story: StoryRecord): NewsStory {
  const [lead, ...others] = story.articles;
  const state = noteState(story);
  return {
    id: story.id,
    firstPublishedAt: story.firstPublishedAt,
    hiddenAt: story.hiddenAt,
    lead: toStoryArticle(lead),
    others: others.map(toStoryArticle),
    publishers: new Set(story.articles.map(({ sourceId }) => sourceId)).size,
    independentSources: countIndependentSources(story.articles),
    thread: story.thread,
    note: toStoryNote(state, story.articles),
    noteState: state,
  };
}
