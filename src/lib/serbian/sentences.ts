import { normalizeForSearch } from "./normalize";
import { cyrillicToLatin } from "./transliterate";

/** Abbreviations that never end a sentence: "prof. Petrović", "npr. Beograd". */
const ABBREVIATIONS: ReadonlySet<string> = new Set(
  "dr mr prof doc akad inž ing dipl gosp g gđa gđica ul br str čl sv npr tzv tj".split(" "),
);

/** Closing marks, a space, and something that can begin a sentence. */
const BREAK = /[.!?…]["”“’)\]»]*\s+(?=["„“‘'(«–—-]*\s?[\p{Lu}\d])/gu;

/** "prof.", "Đ." and "28." go on; "liniji 7." goes on only when another number follows. */
function goesOn(before: string, after: string): boolean {
  const word = /([\p{L}\d]+)\.$/u.exec(cyrillicToLatin(before))?.[1];
  if (word === undefined) return false;
  if (/^\d+$/.test(word)) return /^\d/.test(after);
  return /^\p{Lu}\p{Ll}?$/u.test(word) || ABBREVIATIONS.has(word.toLowerCase());
}

/** The sentences of a text, as written. A line break ends one too. */
export function splitSentences(text: string): string[] {
  return text.split(/\n+/).flatMap((line) => {
    const sentences: string[] = [];
    let start = 0;
    for (const match of line.matchAll(BREAK)) {
      const end = match.index + match[0].length;
      if (goesOn(line.slice(start, match.index + 1), line.slice(end))) continue;
      sentences.push(line.slice(start, end).trim());
      start = end;
    }
    return [...sentences, line.slice(start).trim()].filter((sentence) => sentence.length > 0);
  });
}

const MIN_QUOTE_WORDS = 3;

/**
 * Where a quotation stands among the sentences of a text: the first and the last
 * one it touches. Script, case, diacritics and punctuation do not matter, every
 * word and its place do. Null when it stands nowhere or is too short to tell.
 */
export function locateQuote(
  sentences: readonly string[],
  quote: string,
): { from: number; to: number } | null {
  const wordsOf = (text: string) => normalizeForSearch(text).split(" ").filter(Boolean);
  const wanted = wordsOf(quote);
  if (wanted.length < MIN_QUOTE_WORDS) return null;
  const words = sentences.flatMap((sentence, index) =>
    wordsOf(sentence).map((word) => ({ word, index })),
  );
  for (let at = 0; at + wanted.length <= words.length; at++) {
    if (!wanted.every((word, offset) => words[at + offset]?.word === word)) continue;
    const from = words[at]?.index ?? 0;
    return { from, to: words[at + wanted.length - 1]?.index ?? from };
  }
  return null;
}
