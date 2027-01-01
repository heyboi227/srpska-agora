import { and, asc, eq, gte, inArray, ne } from "drizzle-orm";
import type { AgoraConfig } from "@/lib/config/schema";
import type { Db } from "@/lib/db/client";
import {
  articles,
  comments,
  communities,
  communityMemberships,
  feedReads,
  personas,
  schedulerDecisions,
  sources,
  storyNotes,
  threads,
  threadSummaries,
} from "@/lib/db/schema";
import { PARTY_POLITICS_WINDOW_DAYS, POLITICS_COMMUNITY } from "@/lib/news/party-politics";
import { loadNewsThreads, type NewsThreadRecord } from "@/lib/queries/news-texts";
import type { NewsRecord } from "./day";

/** What the database holds after a news day; the checks compare it with what really happened. */

export interface StoredArticle {
  id: string;
  storyId: string | null;
  publisher: string;
  url: string;
  title: string;
  excerpt: string;
  publishedAt: Date;
  dateOnly: boolean;
  retrievedAt: Date;
}

export interface StoredNote {
  storyId: string;
  status: (typeof storyNotes.$inferSelect)["status"];
  createdAt: Date;
  points: { text: string; articleIds: string[] }[];
  /** Its sentences, the one on what is open included. */
  texts: string[];
  readArticles: string[];
}

/** A persona in one of its communities. */
export interface Speaker {
  community: string;
  activeHours: { from: number; to: number };
  maxPerDay: number;
  /** For so long it says nothing after it has written something. */
  restMinutes: number;
  /** When it wrote something, anywhere on the forum. */
  spokeAt: Date[];
}

export interface NewsFacts {
  record: NewsRecord;
  start: Date;
  end: Date;
  workerOutage: { from: Date; to: Date } | null;
  /** Whether the personas took sides in politics, or were neutral. */
  takesSides: boolean;
  articles: StoredArticle[];
  /** Every read of a feed: how it failed, or null. */
  reads: { publisher: string; at: Date; code: string | null }[];
  /** Every attempt at a note, oldest first. */
  notes: StoredNote[];
  threads: NewsThreadRecord[];
  /** What was said in Politika during the day, about news or anything else; a summary has no author. */
  politics: { author: string | null; body: string; at: Date }[];
  /** Replies that came to nothing, oldest first: stopped by the checks, or given up after errors. */
  lostReplies: { threadId: string | null; at: Date; wasStopped: boolean }[];
  /** Opening posts about news that the checks stopped. */
  stoppedOpenings: { community: string | null; at: Date }[];
  speakers: Speaker[];
  /** All threads that could be read since a week before the day, whatever they are about. */
  allThreads: {
    communityId: string;
    storyId: string | null;
    isPartyPolitical: boolean;
    createdAt: Date;
    hiddenAt: Date | null;
  }[];
}

async function loadPolitics(db: Db, since: Date): Promise<NewsFacts["politics"]> {
  const opened = await db
    .select({
      id: threads.id,
      author: personas.displayName,
      body: threads.body,
      at: threads.createdAt,
    })
    .from(threads)
    .innerJoin(personas, eq(personas.id, threads.authorPersonaId))
    .innerJoin(communities, eq(communities.id, threads.communityId))
    .where(eq(communities.slug, POLITICS_COMMUNITY));
  const threadIds = opened.map(({ id }) => id);
  const replies = await db
    .select({ author: personas.displayName, body: comments.body, at: comments.createdAt })
    .from(comments)
    .innerJoin(personas, eq(personas.id, comments.authorPersonaId))
    .where(inArray(comments.threadId, threadIds));
  const summaries = await db
    .select({ body: threadSummaries.body, at: threadSummaries.createdAt })
    .from(threadSummaries)
    .where(inArray(threadSummaries.threadId, threadIds));
  return [
    ...opened,
    ...replies,
    ...summaries.map((summary) => ({ ...summary, author: null })),
  ].filter(({ at }) => at >= since);
}

export async function loadNewsFacts(
  db: Db,
  {
    limits: shared,
    ...run
  }: Pick<NewsFacts, "record" | "start" | "end" | "workerOutage"> & {
    /** What the configuration allows every persona. */
    limits: AgoraConfig["personas"];
  },
): Promise<NewsFacts> {
  const weekBefore = new Date(run.start.getTime() - PARTY_POLITICS_WINDOW_DAYS * 86_400_000);
  const notes = await db.select().from(storyNotes).orderBy(asc(storyNotes.createdAt));
  const spoken = await db
    .select({
      kind: schedulerDecisions.kind,
      outcome: schedulerDecisions.outcome,
      community: communities.slug,
      threadId: schedulerDecisions.threadId,
      targetId: schedulerDecisions.targetId,
      personaId: schedulerDecisions.personaId,
      at: schedulerDecisions.createdAt,
    })
    .from(schedulerDecisions)
    .leftJoin(communities, eq(communities.id, schedulerDecisions.communityId))
    .where(
      and(
        inArray(schedulerDecisions.kind, ["thread", "reply", "revision"]),
        ne(schedulerDecisions.outcome, "skipped"),
      ),
    )
    .orderBy(asc(schedulerDecisions.createdAt));
  const spokenBy = Map.groupBy(spoken, ({ personaId }) => personaId);
  const members = await db
    .select({ id: personas.id, limits: personas.limits, community: communities.slug })
    .from(communityMemberships)
    .innerJoin(personas, eq(personas.id, communityMemberships.personaId))
    .innerJoin(communities, eq(communities.id, communityMemberships.communityId));
  return {
    ...run,
    takesSides: shared.takePoliticalSides,
    articles: await db
      .select({
        id: articles.id,
        storyId: articles.storyId,
        publisher: sources.slug,
        url: articles.canonicalUrl,
        title: articles.title,
        excerpt: articles.excerpt,
        publishedAt: articles.publishedAt,
        dateOnly: articles.publishedDateOnly,
        retrievedAt: articles.retrievedAt,
      })
      .from(articles)
      .innerJoin(sources, eq(sources.id, articles.sourceId))
      .where(eq(articles.isFixture, false)),
    reads: await db
      .select({
        publisher: sources.slug,
        at: feedReads.startedAt,
        code: feedReads.errorCode,
      })
      .from(feedReads)
      .innerJoin(sources, eq(sources.id, feedReads.sourceId))
      .orderBy(asc(feedReads.startedAt)),
    notes: notes.map(({ storyId, status, createdAt, points, unclear, readArticles }) => ({
      storyId,
      status,
      createdAt,
      points,
      texts: [...points.map(({ text }) => text), ...(unclear ? [unclear] : [])],
      readArticles: readArticles.map(({ id }) => id),
    })),
    threads: await loadNewsThreads(db, { openedSince: run.start }),
    politics: await loadPolitics(db, run.start),
    lostReplies: spoken.flatMap(({ kind, outcome, threadId, at }) =>
      kind === "reply" && (outcome === "quarantined" || outcome === "failed")
        ? [{ threadId, at, wasStopped: outcome === "quarantined" }]
        : [],
    ),
    // The target of a new thread is its story.
    stoppedOpenings: spoken.flatMap(({ kind, outcome, targetId, community, at }) =>
      kind === "thread" && targetId && outcome === "quarantined" ? [{ community, at }] : [],
    ),
    speakers: members.map(({ id, limits, community }) => ({
      community,
      activeHours: limits.activeHours,
      maxPerDay: Math.min(
        limits.maxContentActionsPerDay,
        shared.maxContentActionsPerPersonaPerDay,
      ),
      restMinutes: Math.max(limits.replyCooldownMinutes, shared.minimumReplyCooldownMinutes),
      spokeAt: (spokenBy.get(id) ?? []).map(({ at }) => at),
    })),
    allThreads: await db
      .select({
        communityId: threads.communityId,
        storyId: threads.storyId,
        isPartyPolitical: threads.isPartyPolitical,
        createdAt: threads.createdAt,
        hiddenAt: threads.hiddenAt,
      })
      .from(threads)
      .where(
        and(
          inArray(threads.status, ["published", "hidden"]),
          gte(threads.createdAt, weekBefore),
        ),
      ),
  };
}
