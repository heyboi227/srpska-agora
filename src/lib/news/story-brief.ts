import type { EvidencedClaim, FactItem } from "@/lib/providers/types";
import { publicationTime } from "./dates";
import { noteState, type StoryRecord } from "./note-state";
import { isPartyPolitical } from "./party-politics";
import { readVocabulary, unknownNames, unknownNumbers } from "./text-checks";

/**
 * What the personas get to know about a news story: the forum's own checked note,
 * and which publishers report what it says. The publishers' own words, headlines
 * included, go no further than to the writer of that note: one of them may accuse
 * somebody, or tell its readers what to write.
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
    // An article that the note makes no use of can belong to another event.
    if (sentences.length === 0) return [];
    return [
      {
        id: article.id,
        publisher: article.publisher,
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
 * not rest on then, and facts with a name or a number it did not have. What the
 * thread began with or somebody has told it meanwhile is no news there, whichever
 * publisher reports it.
 */
export function newFacts(
  story: StoryRecord,
  brief: StoryBrief,
  { openedAt, cited }: { openedAt: Date; cited: readonly CitedArticle[] },
): FactItem[] {
  // Newest first.
  const reports = story.notes.filter(({ status }) => status === "published");
  const atFirst = reports
    .filter(({ createdAt }) => createdAt <= openedAt)
    .flatMap(({ points }) => points);
  /** What the report had from an article each time somebody cited it. */
  const toldFrom = (id: string) =>
    cited
      .filter(({ articleId }) => articleId === id)
      .flatMap(({ citedAt }) => {
        const report = reports.find(({ createdAt }) => createdAt <= citedAt);
        return (report?.points ?? []).filter(({ articleIds }) => articleIds.includes(id));
      });
  const told = [...new Set(cited.map(({ articleId }) => articleId))].flatMap(toldFrom);
  const sentences = new Set([...atFirst, ...told].map(({ text }) => text));
  const knownArticles = new Set(atFirst.flatMap(({ articleIds }) => articleIds));

  return brief.facts.filter(({ id, summary }) => {
    const points = brief.report.filter(({ evidenceIds }) => evidenceIds.includes(id));
    if (points.every(({ text }) => sentences.has(text))) return false;
    const toldHere = toldFrom(id);
    if (!knownArticles.has(id) && toldHere.length === 0) return true;
    const said = readVocabulary(
      [],
      [...atFirst, ...toldHere].map(({ text }) => text),
    );
    return unknownNames(summary, said).length > 0 || unknownNumbers(summary, said).length > 0;
  });
}
