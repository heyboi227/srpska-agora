import { relativeDays } from "@/lib/news/note-checks";
import { SeededRandom } from "@/lib/random";
import { cyrillicToLatin } from "@/lib/serbian/transliterate";
import {
  syntheticUsage,
  type StoryNoteProvider,
  type StoryNoteRequest,
  type StoryNoteResult,
} from "../types";

/**
 * Deterministic notes for tests and simulations. A note repeats the beginning
 * of each publisher's headline inside a fixed sentence, so it passes the same
 * checks as a real one. It never appears on a real story: notes are written
 * only in live mode.
 */

/** Short enough not to count as copied. */
const HEADLINE_WORDS = 6;

const SENTENCES = [
  (headline: string) => `Glavna tema je „${headline}“, uz podatke koji su za sada dostupni.`,
  (headline: string) => `O istom događaju piše i ovo: „${headline}“.`,
  (headline: string) => `Treći izvor naglašava „${headline}“.`,
];

const OPEN_QUESTIONS: readonly (string | null)[] = [
  null,
  "Izvori za sada ne navode sve pojedinosti.",
  "Nije poznato kada će biti novih podataka.",
];

export class MockStoryNoteProvider implements StoryNoteProvider {
  readonly name = "mock";
  readonly model = "mock-deterministic-v1";
  readonly configured = true;

  async writeNote(request: StoryNoteRequest): Promise<StoryNoteResult> {
    const rng = new SeededRandom(request.seed);
    const points = request.sources.slice(0, SENTENCES.length).map(({ id, title }, index) => {
      const words = cyrillicToLatin(title)
        .replace(/["„“”]/g, "")
        .split(/\s+/);
      const beginning = words.slice(0, HEADLINE_WORDS).join(" ");
      const headline = relativeDays(beginning)
        .reduce((rest, day) => rest.replace(day, ""), beginning)
        .replace(/\s+/g, " ")
        .replace(/[\s.,:;–—-]+$/, "")
        .trimStart();
      return { text: SENTENCES[index]?.(headline) ?? headline, sourceIds: [id] };
    });
    const unclear = rng.pick(OPEN_QUESTIONS);
    const slugs = request.communities.map(({ slug }) => slug);
    const output = {
      sensitivity: [],
      points,
      unclear,
      community: slugs.length > 0 ? rng.pick(slugs) : null,
      isPartyPolitical: false,
    };
    return {
      ...output,
      usage: syntheticUsage(request, JSON.stringify(output)),
      provider: this.name,
      model: this.model,
    };
  }
}
