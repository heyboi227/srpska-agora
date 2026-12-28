import { cyrillicToLatin } from "@/lib/serbian/transliterate";
import type { Sensitivity } from "./sensitivity";

/**
 * A story note: one to three sentences in the forum's own words, each with the
 * articles that say it, and at most one more on what is still unclear. The page
 * sets the publishers' names beside a sentence; the sentence itself never names
 * them, so a model cannot put words in the wrong mouth.
 */

export const NOTE_LIMITS = {
  /** Articles the writer gets to read. */
  sources: 6,
  points: 3,
  pointChars: 280,
  unclearChars: 220,
} as const;

/** What the writer returns. The code decides what becomes of it. */
export interface StoryNoteDraft {
  sensitivity: Sensitivity[];
  /** Sources go by the names the writer was given: "S1", "S2". */
  points: { text: string; sourceIds: string[] }[];
  unclear: string | null;
  /** Slug of the community the story suits; null when nothing ties it to Serbia. */
  community: string | null;
  isPartyPolitical: boolean;
}

/** Notes are in Latin script and hold one line per passage, whatever the writer returned. */
export function tidyDraft(draft: StoryNoteDraft): StoryNoteDraft {
  const line = (text: string) => cyrillicToLatin(text).replace(/\s+/g, " ").trim();
  return {
    ...draft,
    sensitivity: [...new Set(draft.sensitivity)],
    points: draft.points
      .map(({ text, sourceIds }) => ({ text: line(text), sourceIds: [...new Set(sourceIds)] }))
      .filter(({ text }) => text.length > 0),
    unclear: line(draft.unclear ?? "") || null,
  };
}

/** The articles worth reading: the first from every publisher, then the newest ones. */
export function chooseNoteArticles<T extends { publisher: string; publishedAt: Date }>(
  articles: readonly T[],
): T[] {
  const byTime = articles.toSorted((a, b) => a.publishedAt.getTime() - b.publishedAt.getTime());
  const publishers = new Set<string>();
  const first: T[] = [];
  const further: T[] = [];
  for (const article of byTime) {
    (publishers.has(article.publisher) ? further : first).push(article);
    publishers.add(article.publisher);
  }
  const chosen = new Set([...first, ...further.reverse()].slice(0, NOTE_LIMITS.sources));
  return byTime.filter((article) => chosen.has(article));
}

/** An accusation needs a second independent source; every other label is final. */
export function staysHeadline(
  sensitivity: readonly Sensitivity[],
  independentSources: number,
): boolean {
  return sensitivity.some((reason) => reason !== "accusation" || independentSources < 2);
}
