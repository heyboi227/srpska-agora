import type { EvidencedClaim, FactItem } from "@/lib/providers/types";
import { publicationTime } from "./dates";
import { noteState, type StoryRecord } from "./note-state";
import { isPartyPolitical } from "./party-politics";
import { readVocabulary, unknownNames, unknownNumbers } from "./text-checks";

/**
 * What the personas get to know about a news story: its headlines and the
 * forum's own checked note. The publishers' texts go no further than to the
 * writer of that note.
 */
export interface StoryBrief {
  storyId: string;
  /** The community that the note names. */
  communityId: string;
  isPartyPolitical: boolean;
  /** When the note was written. */
  writtenAt: Date;
  /** The articles behind the note, oldest first, each with the sentences that rest on it. */
  facts: FactItem[];
  /** The note's sentences with the ids of their articles. */
  report: EvidencedClaim[];
  /** What the sources leave open. */
  unclear: string | null;
}

/** The brief, or null while the forum has nothing checked to talk about, or must not talk. */
export function storyBrief(story: StoryRecord): StoryBrief | null {
  const state = noteState(story);
  if (story.hiddenAt || state.kind !== "shown" || !state.note.communityId) return null;
  const { points, unclear, communityId, createdAt } = state.note;
  const facts = story.articles.flatMap((article): FactItem[] => {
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
      },
    ];
  });
  return {
    storyId: story.id,
    communityId,
    // The writer's judgment, and the words in case it missed something.
    isPartyPolitical:
      state.note.isPartyPolitical || isPartyPolitical(points.map(({ text }) => text)),
    writtenAt: createdAt,
    facts,
    report: points.map(({ text, articleIds }) => ({ text, evidenceIds: articleIds })),
    unclear,
  };
}

/** A citation in a discussion: which article, and when. */
export interface CitedArticle {
  articleId: string;
  citedAt: Date;
}

/**
 * What has happened since a discussion began: facts from articles the report did
 * not rest on then, and facts with a name or a number it did not have. A fact
 * that somebody has cited since the report was last written is no news there.
 */
export function newFacts(
  story: StoryRecord,
  brief: StoryBrief,
  { openedAt, cited }: { openedAt: Date; cited: readonly CitedArticle[] },
): FactItem[] {
  const before = story.notes
    .filter(({ status, createdAt }) => status === "published" && createdAt <= openedAt)
    .flatMap(({ points }) => points);
  const knownArticles = new Set(before.flatMap(({ articleIds }) => articleIds));
  const said = readVocabulary(
    [],
    before.map(({ text }) => text),
  );
  return brief.facts.filter(({ id, summary }) => {
    if (cited.some((c) => c.articleId === id && c.citedAt >= brief.writtenAt)) return false;
    return (
      !knownArticles.has(id) ||
      unknownNames(summary, said).length > 0 ||
      unknownNumbers(summary, said).length > 0
    );
  });
}
