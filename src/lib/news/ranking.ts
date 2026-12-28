/**
 * The order of stories in the news panel. More independent sources, a later
 * first publication and a note under the headline bring a story forward. Every
 * further story led by the same publisher moves back a little, so one busy
 * publisher does not easily fill it.
 */

export interface RankableStory {
  firstPublishedAt: Date;
  independentSources: number;
  /** The article whose headline stands for the story. */
  lead: { publisher: string };
  /** The forum's note, or null while there is none to show. */
  note: object | null;
}

const HOUR = 3_600_000;
/** One more independent source is worth as much as being this much newer. */
const HOURS_PER_SOURCE = 12;
/** What every story shown before from the same publisher costs, in sources. */
const REPEATED_PUBLISHER_COST = 0.5;
/** What a note is worth, in sources: it tells the reader more than a headline does. */
const NOTE_WORTH = 0.5;

/** The first `limit` stories, best first. */
export function rankStories<T extends RankableStory>(
  stories: readonly T[],
  { now, limit }: { now: Date; limit: number },
): T[] {
  const ranked: T[] = [];
  const waiting = new Set(stories);
  const timesLed = new Map<string, number>();
  while (ranked.length < limit && waiting.size > 0) {
    let best: { story: T; value: number } | null = null;
    for (const story of waiting) {
      const hours = (now.getTime() - story.firstPublishedAt.getTime()) / HOUR;
      const repeats = timesLed.get(story.lead.publisher) ?? 0;
      const value =
        story.independentSources +
        (story.note ? NOTE_WORTH : 0) -
        hours / HOURS_PER_SOURCE -
        repeats * REPEATED_PUBLISHER_COST;
      if (!best || value > best.value) best = { story, value };
    }
    if (!best) break;
    const { publisher } = best.story.lead;
    ranked.push(best.story);
    waiting.delete(best.story);
    timesLed.set(publisher, (timesLed.get(publisher) ?? 0) + 1);
  }
  return ranked;
}
