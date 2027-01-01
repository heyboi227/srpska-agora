import { latinToCyrillic } from "./latin-to-cyrillic";
import { analyzeScript, type ScriptProfile } from "./script";
import { cyrillicToLatin } from "./transliterate";

/**
 * A text in one script with a few letters of the other. As names, brands and
 * quotations they belong there; in the middle of a sentence they are a slip,
 * and models make it now and then.
 */

const hasBoth = ({ latin, cyrillic }: ScriptProfile) => latin > 0 && cyrillic > 0;

/** Gives a word with letters of both scripts those of its text: "министarki" becomes "министарки". */
export function unifyMixedWords(input: string): string {
  const text = input.normalize("NFC");
  const { dominant } = analyzeScript(text);
  if (dominant !== "Latin" && dominant !== "Cyrillic") return text;
  return text.replace(/\p{L}+/gu, (word) => {
    if (!hasBoth(analyzeScript(word))) return word;
    const latin = cyrillicToLatin(word);
    return dominant === "Latin" ? latin : latinToCyrillic(latin);
  });
}

const QUOTATION = [
  String.raw`[„“"][^„“”"\n]+[“”"]`,
  String.raw`[‚‘'][^‚‘’'\n]+[‘’']`,
  String.raw`[«»][^«»\n]+[«»]`,
].join("|");

/** A text without what stands in quotation marks, which can be somebody else's words. */
export const withoutQuotations = (text: string): string =>
  text.replace(new RegExp(QUOTATION, "gu"), " ");

/** What may be in either script: quotations, addresses, and units after a number. */
const EITHER_SCRIPT = new RegExp(
  [QUOTATION, String.raw`\S*(?:[@/#]|\.\p{L})\S*`, String.raw`\d\s?\p{L}{1,3}(?![\p{L}])`].join(
    "|",
  ),
  "gu",
);

/** Ordinary words that stand in the other script than the rest: "okvir" in a Cyrillic sentence. */
export function wordsInOtherScript(text: string): string[] {
  const { dominant } = analyzeScript(text);
  if (dominant !== "Latin" && dominant !== "Cyrillic") return [];
  const words = text.replace(EITHER_SCRIPT, " ").match(/\p{L}+/gu) ?? [];
  return words.filter((word) => {
    const { latin, cyrillic } = analyzeScript(word);
    // A capital marks a name, a brand or initials.
    return word === word.toLowerCase() && (dominant === "Latin" ? cyrillic : latin) > 0;
  });
}
