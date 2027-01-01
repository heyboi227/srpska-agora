import { normalizeForSearch } from "@/lib/serbian/normalize";
import { cyrillicToLatin } from "@/lib/serbian/transliterate";
import { NOTE_LIMITS, type StoryNoteDraft } from "./notes";
import { findLink, findUnknownFacts, wordsOf, type SourceText } from "./text-checks";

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

/** This many words in a row are the publisher's sentence, not the forum's. */
const COPIED_WORDS = 10;
const RELATIVE_DAY =
  /^(?:danas|juce|jucer|sutra|prekjuce|prekosutra|jutros|veceras|nocas|sinoc|preksinoc)(?:a?s?nj\p{L}+)?$/u;
const WEEKDAY =
  "(?:ponedelj(?:ak|ka)|utor(?:ak|ka)|sred[eu]|četvrt(?:ak|ka)|pet(?:ak|ka)|subot[eu]|nedelj[eu])";
/** What is so every week needs no date. */
const WEEKLY = new RegExp(`od ${WEEKDAY} do ${WEEKDAY}`, "giu");
const WHICH_ONE =
  "(?:u|za|od|do|pre|posle|nakon|ov(?:og|e)|prošl(?:og|e)|sledeć(?:eg|e)|naredn(?:og|e)|iduć(?:eg|e))";
/** "U utorak", "do petka", "prošle nedelje": another day a week later, unless the date stands beside it. */
const UNDATED_WEEKDAY = new RegExp(
  String.raw`(?<!\p{L}|\d\.\s?\p{L}{3,10},?\s)${WHICH_ONE} ${WEEKDAY}(?!\p{L}|\sdana|[\s,(]*\d)`,
  "giu",
);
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

/** Outside names, such as the newspaper "Danas" or a man called Vasa. */
const plainWords = (text: string) =>
  wordsOf(text).filter(({ raw, startsSentence }) => startsSentence || /^\p{Ll}/u.test(raw));

/** "Danas", "u utorak": the words in a text that mean another day to a later reader. */
export function relativeDays(text: string): string[] {
  const words = plainWords(text).filter(({ folded }) => RELATIVE_DAY.test(folded));
  const weekdays = cyrillicToLatin(text).replace(WEEKLY, "").match(UNDATED_WEEKDAY) ?? [];
  return [...words.map(({ raw }) => raw), ...weekdays];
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
    const days = relativeDays(text);
    if (days.length > 0) add("relative_day", list(days));
    const address = plainWords(text).filter(({ folded }) => ADDRESS.test(folded));
    if (address.length > 0) add("addresses_reader", list(address.map(({ raw }) => raw)));
    const link = findLink(text);
    if (link) add("link_in_note", link);
  }
  return problems;
}
