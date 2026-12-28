import { and, eq, exists, gt, inArray, isNull, or } from "drizzle-orm";
import type { AgoraConfig } from "@/lib/config/schema";
import type { DbOrTx } from "@/lib/db/client";
import { stories, storyNotes } from "@/lib/db/schema";
import { countRecentThreads, loadCitedArticles } from "@/lib/domain/discussions";
import {
  hasUnreadReport,
  needsNote,
  unreadSince,
  type StoryRecord,
} from "@/lib/news/note-state";
import { findNeighbours, tellsOfHarm } from "@/lib/news/neighbours";
import { writesNotes } from "@/lib/news/notes";
import { countIndependentSources } from "@/lib/news/origins";
import type { RecentThreads } from "@/lib/news/party-politics";
import { rankStories } from "@/lib/news/ranking";
import { newFacts, storyBrief, type CitedArticle } from "@/lib/news/story-brief";
import { loadStories } from "@/lib/news/story-records";
import { toNewsStory } from "@/lib/queries/stories";
import type { TopicText } from "@/lib/serbian/similarity";
import { MAX_NOTE_WAIT_HOURS } from "./weights";

/** The part of the scheduler's snapshot that comes from the news. */

const HOUR_MS = 3_600_000;

/** A story that waits for a note. */
export interface SnapshotStory {
  id: string;
  firstPublishedAt: Date;
  independentSources: number;
  isOnHomePage: boolean;
  /** Its thread waits for the note as well. */
  isDiscussed: boolean;
  /** It is discussed, or may be about the same event as a story that is. */
  concernsDiscussion: boolean;
  /** It concerns a discussion, and a report in it has waited long enough. */
  isUrgent: boolean;
}

/** A story with a note and without a thread: something to open one about. */
export interface StoryTopic {
  storyId: string;
  /** Where the note puts the story. */
  communityId: string;
  isPartyPolitical: boolean;
  firstPublishedAt: Date;
  independentSources: number;
  text: TopicText;
}

export interface NewsSnapshot {
  /** The next one first. */
  storiesWithoutNote: SnapshotStory[];
  storyTopics: StoryTopic[];
  /** What the stories that have a thread are about. */
  discussedTopics: TopicText[];
  /** By community, for the limit on party politics. */
  recentThreads: Map<string, RecentThreads>;
}

interface LoadedThread {
  id: string;
  storyId: string | null;
  createdAt: Date;
}

/**
 * The threads whose story the forum may go on discussing. Some have not heard of
 * everything in the latest note: since when, and how much of it was told already.
 */
type OpenDiscussions = Map<string, { news: { since: Date; told: number } | null }>;

/** Everything is empty while the forum does not write about news, so nothing of it is planned. */
export async function loadNews(
  db: DbOrTx,
  config: AgoraConfig,
  { threads, now }: { threads: readonly LoadedThread[]; now: Date },
): Promise<NewsSnapshot & { openDiscussions: OpenDiscussions }> {
  if (!writesNotes(config)) {
    return {
      storiesWithoutNote: [],
      storyTopics: [],
      discussedTopics: [],
      recentThreads: new Map(),
      openDiscussions: new Map(),
    };
  }
  const { featuredFreshnessHours, candidateFreshnessHours, maxFeaturedStories } = config.news;
  const hoursAgo = (hours: number) => new Date(now.getTime() - hours * HOUR_MS);
  /** Stories first published since then may be in the news panel... */
  const panelSince = hoursAgo(featuredFreshnessHours);
  /** ...and about those a thread may still be opened. */
  const threadsSince = hoursAgo(candidateFreshnessHours);
  const longAgo = hoursAgo(MAX_NOTE_WAIT_HOURS);
  const publishedNote = db
    .select({ id: storyNotes.id })
    .from(storyNotes)
    .where(and(eq(storyNotes.storyId, stories.id), eq(storyNotes.status, "published")));
  const discussed = threads.flatMap(({ storyId }) => storyId ?? []);
  const records = await loadStories(
    db,
    or(
      and(isNull(stories.hiddenAt), gt(stories.firstPublishedAt, panelSince)),
      and(
        isNull(stories.hiddenAt),
        gt(stories.firstPublishedAt, threadsSince),
        exists(publishedNote),
      ),
      inArray(stories.id, discussed),
    ),
  );
  const recent = records.filter(
    ({ hiddenAt, firstPublishedAt }) => !hiddenAt && firstPublishedAt > threadsSince,
  );
  const withBrief = records.filter((story) => storyBrief(story));
  const neighbours = findNeighbours(withBrief, recent);
  const neighboursOf = ({ id }: StoryRecord) => neighbours.get(id) ?? [];
  const isUnreadForLong = (story: StoryRecord) => (unreadSince(story) ?? now) <= longAgo;
  const talkable = withBrief.filter(
    (story) => !isUnreadForLong(story) && !neighboursOf(story).some(tellsOfHarm),
  );
  return {
    storiesWithoutNote: waitingForNote(recent, {
      nearDiscussed: new Set(records.filter(isDiscussed).flatMap(neighboursOf)),
      panelSince,
      longAgo,
      maxFeaturedStories,
      now,
    }),
    storyTopics: talkable
      .filter(({ thread, firstPublishedAt }) => !thread && firstPublishedAt > threadsSince)
      .flatMap(topicOf),
    discussedTopics: records.filter(({ thread }) => thread).map(textOf),
    recentThreads: await countRecentThreads(db, now),
    openDiscussions: await findOpenDiscussions(db, {
      threads,
      stories: talkable,
      newsUntil: panelSince,
    }),
  };
}

const isDiscussed = ({ thread }: StoryRecord) => thread?.status === "published";

/**
 * The stories being discussed come first, then whatever may belong to a discussion,
 * because it can tell of people who were hurt. The ones on the home page follow, and
 * then the news panel in its order. A report that concerns a discussion and has waited
 * for long passes them all.
 */
function waitingForNote(
  recent: readonly StoryRecord[],
  {
    nearDiscussed,
    panelSince,
    longAgo,
    maxFeaturedStories,
    now,
  }: {
    nearDiscussed: ReadonlySet<StoryRecord>;
    panelSince: Date;
    longAgo: Date;
    maxFeaturedStories: number;
    now: Date;
  },
): SnapshotStory[] {
  const onPanel = recent.filter(({ firstPublishedAt }) => firstPublishedAt > panelSince);
  const ranked = rankStories(onPanel.map(toNewsStory), { now, limit: onPanel.length });
  const places = new Map(ranked.map(({ id }, index) => [id, index]));
  return recent
    .filter((story) => (isDiscussed(story) || places.has(story.id)) && needsNote(story))
    .map((story) => {
      const place = places.get(story.id) ?? onPanel.length;
      const isOnHomePage = place < maxFeaturedStories;
      const groups = [isDiscussed(story), nearDiscussed.has(story), isOnHomePage, true];
      const group = groups.indexOf(true);
      const concernsDiscussion = group < 2;
      const since = (concernsDiscussion ? unreadSince(story) : null) ?? now;
      const isUrgent = since <= longAgo;
      const turn = isUrgent ? -1 : group;
      return { story, isOnHomePage, place, turn, concernsDiscussion, since, isUrgent };
    })
    .sort(
      (a, b) => a.turn - b.turn || a.since.getTime() - b.since.getTime() || a.place - b.place,
    )
    .map(({ story, isOnHomePage, concernsDiscussion, isUrgent }) => ({
      id: story.id,
      firstPublishedAt: story.firstPublishedAt,
      independentSources: countIndependentSources(story.articles),
      isOnHomePage,
      isDiscussed: isDiscussed(story),
      concernsDiscussion,
      isUrgent,
    }));
}

/** The headline and the sentences of the latest note. */
const textOf = ({ articles: [lead], notes }: StoryRecord): TopicText => {
  const points = notes.find(({ status }) => status === "published")?.points ?? [];
  return { title: lead.title, body: points.map(({ text }) => text).join(" ") };
};

function topicOf(story: StoryRecord): StoryTopic[] {
  const brief = storyBrief(story);
  if (!brief || hasUnreadReport(story)) return [];
  return [
    {
      storyId: story.id,
      communityId: brief.communityId,
      isPartyPolitical: brief.isPartyPolitical,
      firstPublishedAt: story.firstPublishedAt,
      independentSources: countIndependentSources(story.articles),
      text: textOf(story),
    },
  ];
}

async function findOpenDiscussions(
  db: DbOrTx,
  given: { threads: readonly LoadedThread[]; stories: readonly StoryRecord[]; newsUntil: Date },
): Promise<OpenDiscussions> {
  const byId = new Map(given.stories.map((story) => [story.id, story]));
  const open = given.threads.flatMap(({ id, storyId, createdAt }) => {
    const story = byId.get(storyId ?? "");
    const brief = story && storyBrief(story);
    return brief ? [{ id, openedAt: createdAt, story, brief }] : [];
  });
  // A note from before the thread has nothing new for it, and after a day it is no news.
  const renewed = open.filter(
    ({ openedAt, brief }) => brief.writtenAt > openedAt && brief.writtenAt > given.newsUntil,
  );
  const cited = await loadCitedArticles(
    db,
    renewed.map(({ id }) => id),
  );
  const news = new Map(
    renewed.flatMap(({ id, story, brief, openedAt }) => {
      const since = brief.writtenAt;
      const countNew = (citations: readonly CitedArticle[]) =>
        newFacts(story, brief, { openedAt, cited: citations }).length;
      const all = cited.get(id) ?? [];
      const untold = countNew(all);
      const told = countNew(all.filter(({ citedAt }) => citedAt < since)) - untold;
      return untold > 0 ? [[id, { since, told }] as const] : [];
    }),
  );
  return new Map(open.map(({ id }) => [id, { news: news.get(id) ?? null }]));
}
