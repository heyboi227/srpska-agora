import { foldSerbianDiacritics } from "@/lib/serbian/normalize";
import { cyrillicToLatin } from "@/lib/serbian/transliterate";
import { belgradeParts } from "@/lib/time";
import { plainNumber, stem } from "./matching";

/**
 * Finds the names and numbers of a text and looks for them in the texts it was
 * written from, without a model. Notes and posts about news both go through
 * this.
 */

/** What a publisher wrote about the event, as far as the forum keeps it. */
export interface SourceText {
  publisher: string;
  credit: string | null;
  title: string;
  excerpt: string;
  /** ISO time, or only the day. */
  publishedAt: string;
}

const DAY_MS = 86_400_000;
/** "U petak" in a source may become a date within this many days of its publication. */
const NEARBY_DAYS = 7;

const MONTHS =
  "januar februar mart april maj jun jul avgust septembar oktobar novembar decembar"
    .split(" ")
    // "Septembar" loses its last "a" in "septembra".
    .map((month) => month.replace(/ar$/, "a?r"));
const DATE = new RegExp(
  String.raw`\b(\d{1,2})\.\s*(${MONTHS.join("|")})\p{L}{0,2}\b(?:\s+(\d{4})\b)?`,
  "giu",
);
/** An address of a site or a person: "https:", "www.", "ime@", "@ime", "nesto.rs". */
const LINK = /\S*(?:https?:|www\.|[\p{L}\d]@|@[\p{L}\d]|[\p{L}\d]\.\p{L}{2,})\S*/iu;
/** Srbija and Srbi need no source on a Serbian forum. */
const HOME = /^srb(?:ij\p{L}+|i|a|e|in|ima)$/u;
/** Two forms of one name that share no letters. */
const OTHER_FORM: Record<string, string> = {
  sad: "ameri",
  ameri: "sad",
  rhmz: "hidro",
  hidro: "rhmz",
};
export const fold = (word: string) => foldSerbianDiacritics(word.toLowerCase());

/** The first address in a text. "28.decembra" has the shape of one too, but it is a date. */
export const findLink = (text: string): string | null =>
  LINK.exec(text.replace(DATE, " "))?.[0] ?? null;

export interface Word {
  /** In Latin script, capitals and diacritics kept. */
  raw: string;
  folded: string;
  startsSentence: boolean;
  /** Nothing but a space or a hyphen stands between it and the word before. */
  continues: boolean;
}

export function wordsOf(text: string): Word[] {
  const latin = cyrillicToLatin(text);
  const found: Word[] = [];
  let previousEnd = 0;
  for (const match of latin.matchAll(/\p{L}+/gu)) {
    const gap = latin.slice(previousEnd, match.index);
    found.push({
      raw: match[0],
      folded: fold(match[0]),
      startsSentence: previousEnd === 0 || /[.!?:–—|]["„“”'‘’(«»]*\s|["„“”'‘’(«»]$/u.test(gap),
      continues: previousEnd > 0 && /^(?:\s+|-)$/.test(gap),
    });
    previousEnd = match.index + match[0].length;
  }
  return found;
}

/** "MUP", "SAD", "KiM": initials rather than a word. */
export const isAcronym = (raw: string) =>
  raw.length <= 6 && (raw.match(/\p{Lu}/gu) ?? []).length > 1;

/** A capital inside a sentence marks a name; at its start only initials and surnames in -ić do. */
function isName({ raw, startsSentence }: Word): boolean {
  if (!/^\p{Lu}./u.test(raw)) return false;
  return !startsSentence || isAcronym(raw) || /\p{L}ić(?:a|u|em)?$/u.test(raw);
}

/** Case endings go, and so does the "a" that "Čačak" loses in "Čačku". "Ana" and "Ane" share "an". */
function forms(folded: string): string[] {
  const without = folded.replace(/([^aeiou])a([^aeiou])$/, "$1$2");
  const short = /^\p{L}{2}[aeiou]$/u.test(folded) ? [folded.slice(0, 2)] : [];
  return [stem(folded), stem(without), ...short];
}

const ADJECTIVE = /[sc]k(?:i|a|o|e|u|og|oga|om|oj|im|ima|ih)$/u;
const INHABITANTS = /^\p{Lu}\p{L}{2,}an(?:in|ina|i|a|e|ima|ka|ke)$/u;

/**
 * How the names begin that an adjective or a word for people speaks of: "ruski"
 * of Rusija, "Užičani" of Užice, "novosadski" of Novi Sad.
 */
function placeRoots({ raw, folded }: Word): string[] {
  if (!ADJECTIVE.test(folded) && !INHABITANTS.test(raw)) return [];
  const joined = /^(\p{L}{3,}?)o(\p{L}{3})/u.exec(folded);
  return joined ? [folded.slice(0, 3), joined[1] ?? "", joined[2] ?? ""] : [folded.slice(0, 3)];
}

/** Whether the letters of "RIK" begin the words from here on, as in "Republička izborna komisija". */
function spelledFrom(at: number, words: readonly Word[], { folded: letters }: Word): boolean {
  return (
    /^\p{Lu}/u.test(words[at]?.raw ?? "") &&
    [...letters].every((letter, i) => words[at + i]?.folded.startsWith(letter))
  );
}

/** The names and numbers that a text may use. */
export interface Vocabulary {
  words: Word[];
  forms: ReadonlySet<string>;
  roots: readonly string[];
  numbers: ReadonlySet<string>;
  /** "28.12." for the days around each publication, and the years they fall in. */
  dates: ReadonlySet<string>;
}

const numbersIn = (text: string) =>
  (text.match(/\d+(?:[.,:]\d+)*/g) ?? []).map((raw) => plainNumber(raw).replace(":", ","));

/** Everything these sources mention, and whatever else is known to be fine. */
export function readVocabulary(
  sources: readonly SourceText[],
  alsoKnown: readonly string[] = [],
): Vocabulary {
  const texts = sources.flatMap(({ publisher, credit, title, excerpt }) => [
    title,
    excerpt,
    publisher,
    credit ?? "",
  ]);
  texts.push(...alsoKnown);
  const words = texts.flatMap(wordsOf);
  const dates = new Set<string>();
  for (const { publishedAt } of sources) {
    for (let offset = -NEARBY_DAYS; offset <= NEARBY_DAYS; offset++) {
      const day = belgradeParts(new Date(Date.parse(publishedAt) + offset * DAY_MS));
      dates.add(`${day.day}.${day.month}.`).add(String(day.year));
    }
  }
  return {
    words,
    forms: new Set(words.flatMap((word) => forms(word.folded))),
    roots: words.flatMap(placeRoots),
    numbers: new Set(texts.flatMap(numbersIn)),
    dates,
  };
}

export function unknownNumbers(text: string, known: Vocabulary): string[] {
  const undated = cyrillicToLatin(text).replace(
    DATE,
    (whole: string, day: string, name: string) => {
      const month =
        MONTHS.findIndex((pattern) => new RegExp(`^${pattern}`, "iu").test(name)) + 1;
      return known.dates.has(`${Number(day)}.${month}.`) ? whole.replace(/^\d+/, "") : whole;
    },
  );
  return numbersIn(undated).filter(
    (number) => !known.numbers.has(number) && !known.dates.has(number),
  );
}

export function unknownNames(text: string, known: Vocabulary): string[] {
  const words = wordsOf(text);
  const acronyms = known.words.filter((word) => isAcronym(word.raw));
  const isKnown = (word: Word, at: number) =>
    HOME.test(word.folded) ||
    forms(word.folded).some(
      (form) => known.forms.has(form) || known.forms.has(OTHER_FORM[form] ?? form),
    ) ||
    known.roots.some((root) => word.folded.startsWith(root)) ||
    // Either side may abbreviate what the other spells out.
    (isAcronym(word.raw)
      ? known.words.some((_, from) => spelledFrom(from, known.words, word))
      : acronyms.some((acronym) =>
          [...acronym.folded].some((_, back) => spelledFrom(at - back, words, acronym)),
        ));
  return words.filter((word, at) => isName(word) && !isKnown(word, at)).map(({ raw }) => raw);
}

export interface UnknownFacts {
  numbers: string[];
  names: string[];
}

/** Numbers and names in a sentence that none of its sources mention. */
export function findUnknownFacts(text: string, sources: readonly SourceText[]): UnknownFacts {
  const known = readVocabulary(sources);
  return { numbers: unknownNumbers(text, known), names: unknownNames(text, known) };
}
