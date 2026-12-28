/**
 * The order of stories in the news panel. More independent sources and a later
 * first publication bring a story forward. Every further story led by the same
 * publisher moves back a little, so one busy publisher does not easily fill it.
 */

export interface RankableStory {
  firstPublishedAt: Date;
  independentSources: number;
  /** The article whose headline stands for the story. */
  lead: { publisher: string };
}

const HOUR = 3_600_000;
/** One more independent source is worth as much as being this much newer. */
const HOURS_PER_SOURCE = 12;
/** What every story shown before from the same publisher costs, in sources. */
const REPEATED_PUBLISHER_COST = 0.5;

/** The first `limit` stories, best first. */
export function rankStories<T extends RankableStory>(
  stories: readonly T[],
  { now, limit }: { now: Date; limit: number },
): T[] {
  const ranked: T[] = [];
  const waiting = new Set(stories);
  while (ranked.length < limit && waiting.size > 0) {
    let best: { story: T; value: number } | null = null;
    for (const story of waiting) {
      const hours = (now.getTime() - story.firstPublishedAt.getTime()) / HOUR;
      const repeats = ranked.filter(
        (other) => other.lead.publisher === story.lead.publisher,
      ).length;
      const value =
        story.independentSources - hours / HOURS_PER_SOURCE - repeats * REPEATED_PUBLISHER_COST;
      if (!best || value > best.value) best = { story, value };
    }
    if (!best) break;
    ranked.push(best.story);
    waiting.delete(best.story);
  }
  return ranked;
}
