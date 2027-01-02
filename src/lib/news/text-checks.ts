import { foldSerbianDiacritics } from "@/lib/serbian/normalize";
import { amountsInWords, numbersInWords } from "@/lib/serbian/number-words";
import { cyrillicToLatin } from "@/lib/serbian/transliterate";
import { belgradeParts } from "@/lib/time";
import { dropEnding, plainNumber, STEM_CHARS } from "./matching";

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

const MONTHS =
  "januar februar mart april maj jun jul avgust septembar oktobar novembar decembar"
    .split(" ")
    // "Septembar" loses its last "a" in "septembra".
    .map((month) => month.replace(/ar$/, "a?r"));
const DATE = new RegExp(
  String.raw`\b(\d{1,2})\.\s*(${MONTHS.join("|")})\p{L}{0,2}\b(?:\s+(\d{4})\b)?`,
  "giu",
);
/** "28.12." */
const SHORT_DATE = /\b(\d{1,2})\.\s?(\d{1,2})\./g;

/** "U petak" is a day at most this far from the publication. */
const NEARBY_DAYS = 7;
/** The days a word means, counted from the day of publication. */
const RELATIVE_DAYS: readonly [RegExp, readonly number[]][] = [
  [/^(?:danas|jutros|veceras)/, [0]],
  [/^nocas/, [-1, 0, 1]],
  [/^(?:juce|sinoc)/, [-1]],
  [/^pre(?:kjuce|ksinoc)/, [-2]],
  [/^sutra/, [1]],
  [/^prekosutra/, [2]],
];
/** The days of the week a word means, Sunday being 0. */
const WEEKDAYS: readonly [RegExp, readonly number[]][] = [
  [/^poned(?:j)?elj/, [1]],
  [/^utor(?:ak|k)/, [2]],
  [/^sr(?:ij)?ed(?:a|e|i|u|om)$/, [3]],
  [/^cetvrt(?:ak|k)/, [4]],
  [/^pet(?:ak|k)/, [5]],
  [/^subot(?:a|e|i|u|om|nj\p{L}+)$/u, [6]],
  [/^ned(?:j)?elj(?:a|e|i|u|om|n\p{L}+)$/u, [0]],
  [/^vikend/, [6, 0]],
];
/** "Za 3 dana", "pre 2 dana", "5 dana". */
const SOME_DAYS = /\b([1-7])\s+dana\b/gi;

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

/** What a name keeps in every case. A form too many does no harm here, one too few does. */
export function nameStems(folded: string): string[] {
  const nominatives = [
    folded,
    // "Čačku" is Čačak, "Šapcu" Šabac, "Radiju" Radio, and "Požezi" Požega.
    folded.replace(/([^aeiou])a([^aeiou])$/, "$1$2").replace(/b(?=[ck]$)/, "p"),
    folded.replace(/io$/, "ija"),
    folded.replace(/ci$/, "ka").replace(/zi$/, "ga"),
  ];
  // "Pančeva" only looks as if it ended like "gradova".
  return nominatives.flatMap((name) => [dropEnding(name), name.replace(/[aeiou]$/, "")]);
}

/** "Ana" and "Ane" share "an"; of longer names the first letters are enough. */
function forms(folded: string): string[] {
  const short = /^\p{L}{2}[aeiou]$/u.test(folded) ? [folded.slice(0, 2)] : [];
  return [...nameStems(folded).map((name) => name.slice(0, STEM_CHARS)), ...short];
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

/** The names, numbers and days that a text may use. */
export interface Vocabulary {
  words: Word[];
  forms: ReadonlySet<string>;
  roots: readonly string[];
  numbers: ReadonlySet<string>;
  /** The numbers that count something, "3" for "tri" too, and not the days of a month. */
  quantities: ReadonlySet<string>;
  /** "28.12." for every day that a source speaks of: "u ponedeljak", "juče", "28.12.". */
  days: ReadonlySet<string>;
  /** The years around the publications. */
  years: ReadonlySet<string>;
}

const numbersIn = (text: string) =>
  (text.match(/\d+(?:[.,:]\d+)*/g) ?? []).map((raw) => plainNumber(raw).replace(":", ","));

/** As `plainNumber` writes them: "2,5". */
const inFigures = (value: number) => String(value).replace(".", ",");

const quantitiesIn = (text: string) => [
  ...numbersIn(cyrillicToLatin(text).replace(DATE, " ").replace(SHORT_DATE, " ")),
  ...numbersInWords(text).map(inFigures),
];

const dayKey = ({ day, month }: { day: number; month: number }) => `${day}.${month}.`;

/**
 * The days that the words of a source mean. The time of its publication alone
 * says nothing: a text of Monday may report what happened on Friday.
 */
function daysNamed({ title, excerpt, publishedAt }: SourceText): string[] {
  const text = `${title}. ${excerpt}`;
  const words = wordsOf(text).map(({ folded }) => folded);
  const mean = (meanings: readonly [RegExp, readonly number[]][]) =>
    new Set(
      meanings.flatMap(([word, days]) => (words.some((found) => word.test(found)) ? days : [])),
    );
  const relative = mean(RELATIVE_DAYS);
  const weekdays = mean(WEEKDAYS);
  const inWords = amountsInWords(text).filter(({ words }) => /^\p{L}+\s+dana$/iu.test(words));
  for (const days of [
    ...[...cyrillicToLatin(text).matchAll(SOME_DAYS)].map(([, count]) => Number(count)),
    ...inWords.flatMap(({ values }) => values),
  ]) {
    relative.add(days).add(-days);
  }

  const days = [...text.matchAll(SHORT_DATE)].map(([, day, month]) =>
    dayKey({ day: Number(day), month: Number(month) }),
  );
  for (let offset = -NEARBY_DAYS; offset <= NEARBY_DAYS; offset++) {
    const day = belgradeParts(new Date(Date.parse(publishedAt) + offset * DAY_MS));
    if (relative.has(offset) || weekdays.has(day.weekday)) days.push(dayKey(day));
  }
  return days;
}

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
  const years = sources.flatMap(({ publishedAt }) =>
    [-NEARBY_DAYS, NEARBY_DAYS].map((offset) =>
      String(belgradeParts(new Date(Date.parse(publishedAt) + offset * DAY_MS)).year),
    ),
  );
  return {
    words,
    forms: new Set(words.flatMap((word) => forms(word.folded))),
    roots: words.flatMap(placeRoots),
    numbers: new Set(texts.flatMap(numbersIn)),
    quantities: new Set(texts.flatMap(quantitiesIn)),
    days: new Set(sources.flatMap(daysNamed)),
    years: new Set(years),
  };
}

/** Numbers without a source, and dates of which no source speaks, with the month: "28. decembra". */
export function unknownNumbers(text: string, known: Vocabulary): string[] {
  const unknown: string[] = [];
  const undated = cyrillicToLatin(text).replace(
    DATE,
    (whole: string, day: string, name: string, year: string | undefined) => {
      const month =
        MONTHS.findIndex((pattern) => new RegExp(`^${pattern}`, "iu").test(name)) + 1;
      const isKnown =
        known.days.has(dayKey({ day: Number(day), month })) ||
        known.numbers.has(String(Number(day)));
      if (!isKnown) unknown.push(whole);
      return year ?? "";
    },
  );
  const numbers = numbersIn(undated).filter(
    (number) =>
      !known.numbers.has(number) && !known.quantities.has(number) && !known.years.has(number),
  );
  return [...unknown, ...numbers, ...unknownAmounts(text, known)];
}

/** "Četiri godine" and "tri miliona" when no source has that number, in words or in figures. */
export const unknownAmounts = (text: string, { quantities }: Vocabulary): string[] =>
  amountsInWords(text)
    .filter(({ values }) => !values.some((value) => quantities.has(inFigures(value))))
    .map(({ words }) => words);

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
