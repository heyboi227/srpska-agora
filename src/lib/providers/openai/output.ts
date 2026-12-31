import { unifyMixedWords } from "@/lib/serbian/other-script";
import { stripInvisible } from "@/lib/serbian/script";

/**
 * How the models mark a source inside a text, asked or not: "cite" and the
 * source's id between private-use characters. The structured answer names the
 * sources already. See https://developers.openai.com/api/docs/guides/citation-formatting
 */
const CITATION_MARKS = /(?:[^\S\n]*\uE200[^\s\uE201]*\uE201?)+([\p{L}\d])?/gu;

/** Prose from the model as it is meant to be read: no marks around it, one script in a word. */
export function tidyOutput(text: string): string {
  const unmarked = text.replace(CITATION_MARKS, (_, next?: string) => (next ? ` ${next}` : ""));
  return unifyMixedWords(stripInvisible(unmarked)).trim();
}
