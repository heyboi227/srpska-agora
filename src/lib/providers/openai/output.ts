import { unifyMixedWords } from "@/lib/serbian/other-script";
import { stripInvisible } from "@/lib/serbian/script";

/**
 * How the models mark a source inside a text, asked or not. The structured answer names
 * the sources already.
 */
const MARKS = [
  // "cite" and the source's id between private-use characters, as in
  // https://developers.openai.com/api/docs/guides/citation-formatting
  /\uE200[^\s\uE201]*\uE201?/,
  // "[S1]", "[1, 2]" and "【1】", with the S of either script.
  /[[【][SС]?\d{1,2}(?:\s?[,;]\s?[SС]?\d{1,2})*[\]】]/,
  // "(S1)", but not "(22)", which can be somebody's age.
  /\([SС]\d{1,2}(?:\s?[,;]\s?[SС]\d{1,2})*\)/,
];
const CITATION_MARKS = new RegExp(
  String.raw`(?:[^\S\n]*(?:${MARKS.map(({ source }) => source).join("|")}))+([\p{L}\d])?`,
  "gu",
);

/** Prose from the model as it is meant to be read: no marks around it, one script in a word. */
export function tidyOutput(text: string): string {
  const unmarked = text
    .replace(CITATION_MARKS, (_, next?: string) => (next ? ` ${next}` : ""))
    .replace(/[^\S\n]{2,}/g, " ");
  return unifyMixedWords(stripInvisible(unmarked)).trim();
}
