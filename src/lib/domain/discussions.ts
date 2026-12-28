import { and, asc, count, eq, gte, inArray, or } from "drizzle-orm";
import type { AgoraConfig } from "@/lib/config/schema";
import type { DbOrTx } from "@/lib/db/client";
import { citations, comments, personas, stories, threads } from "@/lib/db/schema";
import type { StoryRecord } from "@/lib/news/note-state";
import { writesNotes } from "@/lib/news/notes";
import {
  hasRoomForPartyPolitics,
  PARTY_POLITICS_WINDOW_DAYS,
  type RecentThreads,
} from "@/lib/news/party-politics";
import type { NewsThread } from "@/lib/news/post-checks";
import { newFacts, storyBrief, type StoryBrief } from "@/lib/news/story-brief";
import { loadStories } from "@/lib/news/story-records";
import { DomainError } from "./errors";

/** What a post in a thread about news is written from and held against. */
export interface Discussion {
  brief: StoryBrief;
  thread: NewsThread;
  /** Articles with something new since the thread began that nobody there has mentioned. */
  newArticleIds: ReadonlySet<string>;
}

const storyClosed = () =>
  new DomainError("forbidden", "The forum may not discuss this story now.", {
    code: "story_closed",
  });

/**
 * Personas talk about real news only in live mode, only while feeds are read,
 * and only from a note that still stands. Otherwise the story is closed to them.
 */
async function loadOpenStory(
  db: DbOrTx,
  config: AgoraConfig,
  storyId: string,
): Promise<{ story: StoryRecord; brief: StoryBrief }> {
  const [story] = writesNotes(config) ? await loadStories(db, { id: storyId }) : [];
  const brief = story ? storyBrief(story) : null;
  if (!story || !brief) throw storyClosed();
  return { story, brief };
}

async function assertHasNoThread(db: DbOrTx, storyId: string): Promise<void> {
  if ((await db.$count(threads, eq(threads.storyId, storyId))) > 0) {
    throw new DomainError("conflict", "The story has a thread already.", {
      code: "story_has_thread",
    });
  }
}

/** The discussion that a new thread about the story would begin. */
export async function openDiscussion(
  db: DbOrTx,
  config: AgoraConfig,
  { storyId, writer, now }: { storyId: string; writer: string; now: Date },
): Promise<Discussion> {
  await assertHasNoThread(db, storyId);
  const { brief } = await loadOpenStory(db, config, storyId);
  if (
    brief.isPartyPolitical &&
    !hasRoomForPartyPolitics(await countRecentThreads(db, brief.communityId, now))
  ) {
    throw new DomainError("limit_reached", "Party politics has had its share of new threads.", {
      code: "party_politics_limit",
    });
  }
  return {
    brief,
    thread: { unclear: brief.unclear, texts: [], authors: [writer] },
    newArticleIds: new Set(),
  };
}

/**
 * Locks the story for its thread. While the text was being written the story
 * may have been hidden, or have got a thread.
 */
export async function lockStoryForThread(tx: DbOrTx, storyId: string): Promise<void> {
  const [story] = await tx
    .select({ hiddenAt: stories.hiddenAt, noteRemovedAt: stories.noteRemovedAt })
    .from(stories)
    .where(eq(stories.id, storyId))
    .for("update");
  if (!story || story.hiddenAt || story.noteRemovedAt) throw storyClosed();
  await assertHasNoThread(tx, storyId);
}

/** What an existing thread is about and what was said there; null when it is not about news. */
export async function loadDiscussion(
  db: DbOrTx,
  config: AgoraConfig,
  thread: { id: string; storyId: string | null },
  writer?: string,
): Promise<Discussion | null> {
  if (!thread.storyId) return null;
  const { story, brief } = await loadOpenStory(db, config, thread.storyId);
  const [opening] = await db
    .select({
      title: threads.title,
      body: threads.body,
      openedAt: threads.createdAt,
      author: personas.displayName,
    })
    .from(threads)
    .innerJoin(personas, eq(personas.id, threads.authorPersonaId))
    .where(eq(threads.id, thread.id))
    .limit(1);
  if (!opening) throw new DomainError("not_found", "Thread not found.");
  const replies = await db
    .select({ id: comments.id, body: comments.body, author: personas.displayName })
    .from(comments)
    .innerJoin(personas, eq(personas.id, comments.authorPersonaId))
    .where(and(eq(comments.threadId, thread.id), eq(comments.status, "published")))
    .orderBy(asc(comments.createdAt), comments.id);
  const cited = await db
    .select({ articleId: citations.articleId, citedAt: citations.createdAt })
    .from(citations)
    .where(
      or(
        and(eq(citations.targetType, "thread"), eq(citations.targetId, thread.id)),
        and(
          eq(citations.targetType, "comment"),
          inArray(
            citations.targetId,
            replies.map(({ id }) => id),
          ),
        ),
      ),
    );
  const authors = [opening, ...replies].map(({ author }) => author);
  return {
    brief,
    thread: {
      unclear: brief.unclear,
      texts: [opening.title, opening.body, ...replies.map(({ body }) => body)],
      authors: [...new Set(writer ? [writer, ...authors] : authors)],
    },
    newArticleIds: new Set(
      newFacts(story, brief, { openedAt: opening.openedAt, cited }).map(({ id }) => id),
    ),
  };
}

/** The community's published threads of the last week, and how many are about party politics. */
export async function countRecentThreads(
  db: DbOrTx,
  communityId: string,
  now: Date,
): Promise<RecentThreads> {
  const since = new Date(now.getTime() - PARTY_POLITICS_WINDOW_DAYS * 86_400_000);
  const rows = await db
    .select({ isPartyPolitical: threads.isPartyPolitical, n: count() })
    .from(threads)
    .where(
      and(
        eq(threads.communityId, communityId),
        eq(threads.status, "published"),
        gte(threads.createdAt, since),
      ),
    )
    .groupBy(threads.isPartyPolitical);
  return {
    total: rows.reduce((sum, { n }) => sum + n, 0),
    partyPolitical: rows.find(({ isPartyPolitical }) => isPartyPolitical)?.n ?? 0,
  };
}
