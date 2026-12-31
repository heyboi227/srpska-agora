import { SERBIAN_FUNCTION_WORDS } from "@/lib/serbian/lexicon";
import { foldSerbianDiacritics } from "@/lib/serbian/normalize";
import { cyrillicToLatin } from "@/lib/serbian/transliterate";

/**
 * Do two news items report the same event? Decided by the words they share,
 * without a model call. A shared word counts the more, the fewer recent items
 * use it, and the headline of one item may find its words in the other's
 * excerpt.
 *
 * The rule prefers a missed match to a wrong one: a wrong match puts one
 * publisher's name on another event, while a missed match only shows an event
 * twice. How it was measured is in docs/ACCEPTANCE.md.
 */

export interface NewsText {
  title: string;
  excerpt: string;
}

export interface NewsWords {
  /** The headline's words; a full name such as "Novi Sad" is one entry with several stems. */
  headline: readonly { stems: readonly string[]; isName: boolean }[];
  inHeadline: ReadonlySet<string>;
  inExcerpt: ReadonlySet<string>;
}

/** How much a stem says about an item, from 0 (in every recent item) to 1 (in one of them). */
export type WordWeights = (stem: string) => number;

/** Total weight of the shared words that makes two items the same event. */
const MIN_EVIDENCE = 1.4;
/** One publisher seldom reports an event twice, but repeats its regular items every day. */
const SAME_PUBLISHER_FACTOR = 1.5;
const SAME_PUBLISHER_MAX_HOURS = 12;
/** Items 48 hours apart need half as much evidence again as simultaneous ones. */
const EXTRA_EVIDENCE_PER_HOUR = 1 / 96;
/** The part of both headlines, by weight, that the other item must cover. */
const MIN_SHARE = 0.3;
/** With this part of the evidence nothing is joined, but the event may be the same. */
const NEAR_FACTOR = 0.6;
/** A headline word found only in the other item's excerpt. */
const EXCERPT_FACTOR = 0.7;
export const STEM_CHARS = 5;

const words = (list: string): ReadonlySet<string> => new Set(list.trim().split(/\s+/));

/** Marks publishers put on headlines: "(VIDEO)", "UŽIVO". Without diacritics, like the lists below. */
const LABELS = words("video foto fotografija blog uzivo intervju grafika anketa kviz mapa");

/** Words any news item may use: they say nothing about the event unless they belong to a name. */
const COMMON_WORDS = words(`
  kojima kojoj koju cijih cijoj ovim ovoj toj tima svemu svima svaka svoju svojim svojih svojom
  neka neke neku nekim
  kaze kazu rekao rekla rekli izjavio izjavila izjavili kazao kazala saopstio saopstila saopstilo
  saopstili objavio objavila objavilo objavili porucio porucila porucili naveo navela navodi
  navode istakao istakla istice tvrdi tvrde tvrdio najavio najavila najavili najavljuje
  najavljuju ocenio ocenila ocenjuje prenosi prenose pise pisu smatra upozorio upozorila
  upozorava upozoravaju dodao dodala podseca podsecaju
  jutros veceras nocas juce prekjuce sutra danasnji danasnjim dan dana dani danu nedelja nedelje
  nedelju mesec meseca meseci godinama sat sata sati cas casa casova casovima minut minuta
  trenutno konacno
  odsto posto procenat procenta procenata broj broja ukupno oko preko vise manje najvise najmanje
  novi nova novo nove novog novoj novom novih novim
`);

/** Case endings, longest first. */
const ENDINGS = words(`
  ijama ovima evima
  ama ima ova eva ove eve ovi evi oga ega omu emu
  og eg om em oj ih im
  a e i o u
`);

export function dropEnding(word: string): string {
  for (const ending of ENDINGS) {
    if (word.length - ending.length >= 3 && word.endsWith(ending)) {
      return word.slice(0, -ending.length);
    }
  }
  return word;
}

/**
 * A crude stem: the case ending goes, then all but the first five letters.
 * "Krušik", "Krušiku" and "Крушика" meet, and so do "izbori" and "izborima".
 */
export const stem = (word: string): string => dropEnding(word).slice(0, STEM_CHARS);

/** "16.00" is an hour and "1.200" a thousand; a dot or a comma may mark decimals. */
export function plainNumber(raw: string): string {
  return raw
    .replace(/^(\d{1,2})[.:]00$/, "$1")
    .replace(/\.(?=\d{3}(?!\d))/g, "")
    .replace(".", ",");
}

/**
 * Only numbers that seldom meet by chance count: decimals and three digits or
 * more, but not years.
 */
function numberStem(raw: string): string | null {
  const number = plainNumber(raw);
  if (/^(19|20)\d\d$/.test(number)) return null;
  return number.length >= 3 ? `#${number}` : null;
}

interface Word {
  stems: string[];
  isName: boolean;
}

/**
 * The telling words of a text, in either script. Capitals mark names, except at
 * the start of a sentence; capitalised neighbours are one name.
 */
function tellingWords(text: string): Word[] {
  const latin = cyrillicToLatin(text);
  const found: Word[] = [];
  /** The previous word, while a capitalised neighbour may still continue it as a name. */
  let open: Word | null = null;
  let previousEnd = 0;
  for (const match of latin.matchAll(/\d+(?:[.,:]\d+)*|\p{L}+/gu)) {
    const raw = match[0];
    const gap = latin.slice(previousEnd, match.index);
    const startsSentence = previousEnd === 0 || /[.!?:–—|][\s"„“”'‘’(«»]*$/u.test(gap);
    previousEnd = match.index + raw.length;
    const started: Word | null = open;
    open = null;

    if (/^\d/.test(raw)) {
      const number = numberStem(raw);
      if (number) found.push({ stems: [number], isName: false });
      continue;
    }
    const lower = raw.toLowerCase();
    const folded = foldSerbianDiacritics(lower);
    if (LABELS.has(folded)) continue;
    const capitalised = /^\p{Lu}/u.test(raw);
    if (started && capitalised && /^[\s-]+$/.test(gap)) {
      started.stems.push(stem(lower));
      started.isName = true;
      open = started;
      continue;
    }
    const isAcronym = raw.length > 1 && raw.length <= 6 && raw === raw.toUpperCase();
    const isName = isAcronym || (capitalised && !startsSentence);
    const saysNothing =
      lower.length < 3 || SERBIAN_FUNCTION_WORDS.has(folded) || COMMON_WORDS.has(folded);
    if (saysNothing && !isName) continue;
    const word: Word = { stems: [stem(lower)], isName };
    found.push(word);
    if (capitalised) open = word;
  }
  return found;
}

const stemsOf = (found: readonly Word[]) => new Set(found.flatMap((word) => word.stems));

export function readNewsWords({ title, excerpt }: NewsText): NewsWords {
  const headline = tellingWords(title);
  return {
    headline,
    inHeadline: stemsOf(headline),
    inExcerpt: stemsOf(tellingWords(excerpt)),
  };
}

/** Weighs words by how rare they are among the given items. */
export function weighWords(items: readonly NewsWords[]): WordWeights {
  const uses = new Map<string, number>();
  for (const item of items) {
    for (const s of new Set([...item.inHeadline, ...item.inExcerpt])) {
      uses.set(s, (uses.get(s) ?? 0) + 1);
    }
  }
  const all = Math.log(items.length + 1);
  return (s) => (Math.log((items.length + 1) / (uses.get(s) ?? 1)) / all) ** 2;
}

/** The weight of one headline's words that the other item has too, and their share of the headline. */
function coverage(item: NewsWords, other: NewsWords, weigh: WordWeights) {
  let total = 0;
  let shared = 0;
  const counted = new Set<string>();
  for (const { stems } of item.headline) {
    let own = 0;
    let common = 0;
    for (const s of stems) {
      if (counted.has(s)) continue;
      counted.add(s);
      const weight = weigh(s);
      own = Math.max(own, weight);
      if (other.inHeadline.has(s)) common = Math.max(common, weight);
      else if (other.inExcerpt.has(s)) common = Math.max(common, weight * EXCERPT_FACTOR);
    }
    total += own;
    shared += common;
  }
  return { shared, share: total > 0 ? shared / total : 0 };
}

/** Both headlines name somebody or some place, and neither item mentions the other's names. */
function namesDiffer(a: NewsWords, b: NewsWords): boolean {
  const names = (item: NewsWords) =>
    item.headline.filter((word) => word.isName).flatMap((word) => word.stems);
  const mentions = (item: NewsWords, s: string) =>
    item.inHeadline.has(s) || item.inExcerpt.has(s);
  const aNames = names(a);
  const bNames = names(b);
  return (
    aNames.length > 0 &&
    bNames.length > 0 &&
    !aNames.some((s) => mentions(b, s)) &&
    !bNames.some((s) => mentions(a, s))
  );
}

export interface NewsMatch {
  isSame: boolean;
  /**
   * Not enough to join the two, but enough for caution. Whoever published them does
   * not matter, nor how much of the headlines they share.
   */
  isNear: boolean;
  /** Weight of the shared words; tells which of several matches is the best. */
  evidence: number;
}

export function matchNews(
  a: NewsWords,
  b: NewsWords,
  context: { weigh: WordWeights; hoursApart: number; samePublisher: boolean },
): NewsMatch {
  const { weigh, hoursApart, samePublisher } = context;
  const ab = coverage(a, b, weigh);
  const ba = coverage(b, a, weigh);
  const evidence = Math.max(ab.shared, ba.shared);
  const needed = MIN_EVIDENCE * (1 + hoursApart * EXTRA_EVIDENCE_PER_HOUR);
  const isNear = evidence >= needed * NEAR_FACTOR && !namesDiffer(a, b);
  const isSame =
    isNear &&
    evidence >= needed * (samePublisher ? SAME_PUBLISHER_FACTOR : 1) &&
    (ab.share + ba.share) / 2 >= MIN_SHARE &&
    !(samePublisher && hoursApart > SAME_PUBLISHER_MAX_HOURS);
  return { isSame, isNear, evidence };
}
