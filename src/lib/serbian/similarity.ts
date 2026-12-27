import { SERBIAN_FUNCTION_WORDS } from "./lexicon";
import { tokenizeWords } from "./normalize";

/**
 * A cheap "same topic?" check for thread titles. Whole-title trigram similarity
 * does not work here: two titles about one topic often share only one or two
 * words, while unrelated titles share endings and phrases such as "u Srbiji".
 * Instead, the words that carry a title's topic are looked up in the other
 * thread's title and opening post.
 *
 * It sees shared words, not meaning: a paraphrase that shares no words passes,
 * and two angles on one narrow subject may be reported as the same topic.
 */

export interface TopicText {
  title: string;
  body: string;
}

const MIN_WORD_CHARS = 4;
const STEM_CHARS = 5;
/** At least this share of a title's topic words must appear in the other thread. */
const MIN_COVERAGE = 0.5;
/**
 * How many must be shared: two when both titles carry them, three when some
 * are only in an opening post, which has many more words to match by chance.
 */
const MIN_SHARED_IN_TITLE = 2;
const MIN_SHARED = 3;

/** Too common on this forum to say anything about a thread's topic. */
const GENERIC_STEMS: ReadonlySet<string> = new Set(["srbij", "srpsk", "razgo", "tem"]);

/**
 * Crude stem: the first five letters. In short words those five still contain
 * the case ending, so trailing vowels go too: slava, slavi and slavom meet.
 */
function stem(word: string): string {
  const head = word.slice(0, STEM_CHARS);
  return word.length <= STEM_CHARS + 1 ? head.replace(/[aeiou]+$/, "") : head;
}

/** Stems of the words that say what a text is about; script, case and diacritics do not matter. */
export function topicStems(text: string): Set<string> {
  const out = new Set<string>();
  for (const word of tokenizeWords(text)) {
    if (word.length < MIN_WORD_CHARS || SERBIAN_FUNCTION_WORDS.has(word)) continue;
    const s = stem(word);
    if (s.length > 0 && !GENERIC_STEMS.has(s)) out.add(s);
  }
  return out;
}

function titleCoveredBy(title: Set<string>, otherTitle: Set<string>, otherBody: Set<string>) {
  let shared = 0;
  let inTitle = 0;
  for (const s of title) {
    if (otherTitle.has(s)) inTitle += 1;
    if (otherTitle.has(s) || otherBody.has(s)) shared += 1;
  }
  if (inTitle === 0 || shared / title.size < MIN_COVERAGE) return false;
  // A one-word title has only that word to share.
  return inTitle >= Math.min(MIN_SHARED_IN_TITLE, title.size) || shared >= MIN_SHARED;
}

/**
 * True when either title is largely covered by the other thread's title and
 * opening post, and the two titles themselves share a topic word.
 */
export function isSameTopic(a: TopicText, b: TopicText): boolean {
  const aTitle = topicStems(a.title);
  const bTitle = topicStems(b.title);
  return (
    titleCoveredBy(aTitle, bTitle, topicStems(b.body)) ||
    titleCoveredBy(bTitle, aTitle, topicStems(a.body))
  );
}

/** True when every topic word of a short phrase (a persona's interest) is in the title. */
export function titleMentions(title: string, phrase: string): boolean {
  const wanted = topicStems(phrase);
  if (wanted.size === 0) return false;
  const present = topicStems(title);
  return [...wanted].every((s) => present.has(s));
}
