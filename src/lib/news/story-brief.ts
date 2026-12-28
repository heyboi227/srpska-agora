import type { EvidencedClaim, FactItem } from "@/lib/providers/types";
import { publicationTime } from "./dates";
import { noteState, type StoryRecord } from "./note-state";

/**
 * What the personas get to know about a news story: its headlines and the
 * forum's own checked note. The publishers' texts go no further than to the
 * writer of that note.
 */

export interface StoryFact extends FactItem {
  /** Since when the forum has had the text as it stands now. */
  seenAt: Date;
}

export interface StoryBrief {
  storyId: string;
  /** The community that the note names. */
  communityId: string;
  isPartyPolitical: boolean;
  firstPublishedAt: Date;
  /** The articles behind the note, oldest first, each with the sentences that rest on it. */
  facts: StoryFact[];
  /** The note's sentences with the ids of their articles. */
  report: EvidencedClaim[];
  /** What the sources leave open. */
  unclear: string | null;
}

/** The brief, or null while the forum has nothing checked to talk about, or must not talk. */
export function storyBrief(story: StoryRecord): StoryBrief | null {
  const state = noteState(story);
  if (story.hiddenAt || state.kind !== "shown" || !state.note.communityId) return null;
  const { points, unclear, communityId, isPartyPolitical } = state.note;
  const facts = story.articles.flatMap((article): StoryFact[] => {
    const sentences = points.filter(({ articleIds }) => articleIds.includes(article.id));
    // A headline that the note makes no use of can belong to another event.
    if (sentences.length === 0) return [];
    return [
      {
        id: article.id,
        publisher: article.publisher,
        title: article.title,
        summary: sentences.map(({ text }) => text).join(" "),
        publishedAt: publicationTime(article),
        seenAt: article.contentChangedAt ?? article.retrievedAt,
      },
    ];
  });
  return {
    storyId: story.id,
    communityId,
    isPartyPolitical,
    firstPublishedAt: story.firstPublishedAt,
    facts,
    report: points.map(({ text, articleIds }) => ({ text, evidenceIds: articleIds })),
    unclear,
  };
}
