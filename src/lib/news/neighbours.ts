import { matchNews, readNewsWords, weighWords, type NewsWords } from "./matching";
import { noteState, type StoryRecord } from "./note-state";
import type { Sensitivity } from "./sensitivity";

/**
 * The rule that joins reports into stories would rather miss a match than make
 * a wrong one. So the report that people were hurt can stand beside the story
 * it belongs to, and the forum looks at such neighbours before it goes on
 * talking. A needless rest costs a few comments, no more.
 */

const HOUR_MS = 3_600_000;
const HURT: ReadonlySet<Sensitivity> = new Set(["victims", "children", "suicide"]);

/** For each of the given stories, the others that may be about the same event. */
export function findNeighbours(
  given: readonly StoryRecord[],
  all: readonly StoryRecord[],
): Map<string, StoryRecord[]> {
  const words = new Map<string, { at: number; words: NewsWords }[]>();
  for (const story of new Set([...all, ...given])) {
    words.set(
      story.id,
      story.articles.map((article) => ({
        at: article.publishedAt.getTime(),
        words: readNewsWords(article),
      })),
    );
  }
  const weigh = weighWords([...words.values()].flat().map((article) => article.words));
  const areNear = (a: StoryRecord, b: StoryRecord) =>
    (words.get(a.id) ?? []).some((one) =>
      (words.get(b.id) ?? []).some((other) => {
        const hoursApart = Math.abs(one.at - other.at) / HOUR_MS;
        const context = { weigh, hoursApart, samePublisher: false };
        return matchNews(one.words, other.words, context).isNear;
      }),
    );
  return new Map(
    given.map((story) => [
      story.id,
      all.filter((other) => other.id !== story.id && areNear(story, other)),
    ]),
  );
}

/** Whether the story stays a headline because people were hurt. */
export function tellsOfHarm(story: StoryRecord): boolean {
  const state = noteState(story);
  return state.kind === "headline" && state.reasons.some((reason) => HURT.has(reason));
}
