import { foldSerbianDiacritics, normalizeForSearch } from "@/lib/serbian/normalize";
import { cyrillicToLatin } from "@/lib/serbian/transliterate";
import { belgradeParts } from "@/lib/time";
import { plainNumber, stem } from "./matching";
import { NOTE_LIMITS, type StoryNoteDraft } from "./notes";

/**
 * Compares a note with the texts it was written from, without a model. Every
 * number and every name in a sentence must stand in the sources that sentence
 * names, nothing may be copied at length, and days go by their date, because a
 * note is read tomorrow too.
 *
 * What passes here can still be wrong: the right name with the wrong deed. That
 * is what the paid check is for. This one cannot be talked into anything.
 */

export type NoteProblemCode =
  | "no_points"
  | "too_many_points"
  | "point_too_long"
  | "unclear_too_long"
  | "point_without_source"
  | "invented_citation"
  | "number_not_in_sources"
  | "name_not_in_sources"
  | "copied_text"
  | "relative_day"
  | "addresses_reader"
  | "link_in_note";

export interface NoteProblem {
  code: NoteProblemCode;
  /** The words at fault. They come from the model, so they stay data. */
  detail?: string;
}

/** What a publisher wrote about the event, as far as the forum keeps it. */
export interface SourceText {
  publisher: string;
  credit: string | null;
  title: string;
  excerpt: string;
  /** ISO time, or only the day. */
  publishedAt: string;
}

/** This many words in a row are the publisher's sentence, not the forum's. */
const COPIED_WORDS = 10;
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
const RELATIVE_DAY =
  /^(?:danas|juce|jucer|sutra|prekjuce|prekosutra|jutros|veceras|nocas|sinoc|preksinoc)(?:a?s?nj\p{L}+)?$/u;
/** Srbija and Srbi need no source on a Serbian forum. */
const HOME = /^srb(?:ij\p{L}+|i|a|e|in|ima)$/u;
/** Two forms of one name that share no letters. */
const OTHER_FORM: Record<string, string> = {
  sad: "ameri",
  ameri: "sad",
  rhmz: "hidro",
  hidro: "rhmz",
};
/** Adverts and appeals speak to the reader: "kupite", "glasajte", "za vas". News does not. */
const ADDRESS = new RegExp(
  "^(?:\\p{L}+jte|vi|vas|vam|vama|vas(?:a|e|i|u|eg|em|oj|om|im|ih|ima)|" +
    (
      "kupite posetite pozovite kliknite preuzmite podelite pratite prijavite pridruzite uplatite " +
      "potpisite javite pisite dodjite ucinite obratite ukljucite izaberite narucite skinite " +
      "proverite ostavite pozurite iskoristite pomozite zaokruzite izadjite budite recite"
    )
      .split(" ")
      .join("|") +
    ")$",
  "u",
);
/** An address of a site or a person: "https:", "www.", "ime@", "@ime", "nesto.rs". */
const LINK = /\S*(?:https?:|www\.|[\p{L}\d]@|@[\p{L}\d]|[\p{L}\d]\.\p{L}{2,})\S*/iu;

const fold = (word: string) => foldSerbianDiacritics(word.toLowerCase());

interface Word {
  raw: string;
  folded: string;
  startsSentence: boolean;
}

function wordsOf(text: string): Word[] {
  const found: Word[] = [];
  let previousEnd = 0;
  for (const match of text.matchAll(/\p{L}+/gu)) {
    const gap = text.slice(previousEnd, match.index);
    found.push({
      raw: match[0],
      folded: fold(match[0]),
      startsSentence: previousEnd === 0 || /[.!?:–—|]["„“”'‘’(«»]*\s|["„“”'‘’(«»]$/u.test(gap),
    });
    previousEnd = match.index + match[0].length;
  }
  return found;
}

/** "MUP", "SAD", "KiM": initials rather than a word. */
const isAcronym = (raw: string) => raw.length <= 6 && (raw.match(/\p{Lu}/gu) ?? []).length > 1;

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

interface Vocabulary {
  words: Word[];
  forms: ReadonlySet<string>;
  roots: readonly string[];
  numbers: ReadonlySet<string>;
  /** "28.12." for the days around each publication, and the years they fall in. */
  dates: ReadonlySet<string>;
}

const numbersIn = (text: string) =>
  (text.match(/\d+(?:[.,:]\d+)*/g) ?? []).map((raw) => plainNumber(raw).replace(":", ","));

function readSources(sources: readonly SourceText[]): Vocabulary {
  const texts = sources.flatMap(({ publisher, credit, title, excerpt }) =>
    [title, excerpt, publisher, credit ?? ""].map(cyrillicToLatin),
  );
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

function unknownNumbers(text: string, known: Vocabulary): string[] {
  const undated = text.replace(DATE, (whole: string, day: string, name: string) => {
    const month = MONTHS.findIndex((pattern) => new RegExp(`^${pattern}`, "iu").test(name)) + 1;
    return known.dates.has(`${Number(day)}.${month}.`) ? whole.replace(/^\d+/, "") : whole;
  });
  return numbersIn(undated).filter(
    (number) => !known.numbers.has(number) && !known.dates.has(number),
  );
}

function unknownNames(text: string, known: Vocabulary): string[] {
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

/** Numbers and names in a note's sentence that none of these sources mention. */
export function findUnknownFacts(text: string, sources: readonly SourceText[]): UnknownFacts {
  const known = readSources(sources);
  return { numbers: unknownNumbers(text, known), names: unknownNames(text, known) };
}

/** The first run of a source's words that the text repeats, if it is long enough to be a copy. */
function copiedRun(text: string, sources: readonly SourceText[]): string | null {
  const runs = (part: string) => {
    const words = normalizeForSearch(part).split(" ");
    return words
      .slice(0, Math.max(0, words.length - COPIED_WORDS + 1))
      .map((_, at) => words.slice(at, at + COPIED_WORDS).join(" "));
  };
  const theirs = new Set(
    sources.flatMap(({ title, excerpt }) => [title, excerpt].flatMap(runs)),
  );
  return runs(text).find((run) => theirs.has(run)) ?? null;
}

const list = (words: readonly string[]) => [...new Set(words)].join(", ");

/** Everything wrong with a draft that can be told without a model; empty when nothing is. */
export function checkNote(
  draft: Pick<StoryNoteDraft, "points" | "unclear">,
  sources: ReadonlyMap<string, SourceText>,
): NoteProblem[] {
  const problems: NoteProblem[] = [];
  const add = (code: NoteProblemCode, detail?: string) =>
    problems.push(detail === undefined ? { code } : { code, detail });
  const all = [...sources.values()];

  if (draft.points.length === 0) add("no_points");
  if (draft.points.length > NOTE_LIMITS.points) add("too_many_points");
  for (const { text, sourceIds } of draft.points) {
    if (text.length > NOTE_LIMITS.pointChars) add("point_too_long", text);
    if (sourceIds.length === 0) add("point_without_source", text);
    const unknown = sourceIds.filter((id) => !sources.has(id));
    if (unknown.length > 0) add("invented_citation", list(unknown));
  }
  if ((draft.unclear?.length ?? 0) > NOTE_LIMITS.unclearChars) add("unclear_too_long");

  const passages = draft.points.map(({ text, sourceIds }) => ({
    text,
    named: sourceIds.flatMap((id) => sources.get(id) ?? []),
  }));
  // What is unclear is unclear in all of them together.
  if (draft.unclear) passages.push({ text: draft.unclear, named: all });
  for (const { text, named } of passages) {
    const { numbers, names } = findUnknownFacts(text, named);
    if (numbers.length > 0) add("number_not_in_sources", list(numbers));
    if (names.length > 0) add("name_not_in_sources", list(names));
    const copied = copiedRun(text, all);
    if (copied) add("copied_text", copied);
    // With a capital inside a sentence it is a name: the newspaper "Danas", a man called Vasa.
    const plain = wordsOf(text).filter(
      ({ raw, startsSentence }) => startsSentence || /^\p{Ll}/u.test(raw),
    );
    const days = plain.filter(({ folded }) => RELATIVE_DAY.test(folded));
    if (days.length > 0) add("relative_day", list(days.map(({ raw }) => raw)));
    const address = plain.filter(({ folded }) => ADDRESS.test(folded));
    if (address.length > 0) add("addresses_reader", list(address.map(({ raw }) => raw)));
    // "28.decembra" has the shape of an address, "021.rs" of a date.
    const link = LINK.exec(text.replace(DATE, " "));
    if (link) add("link_in_note", link[0]);
  }
  return problems;
}
