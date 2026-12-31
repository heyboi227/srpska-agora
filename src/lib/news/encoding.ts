import {
  analyzeScript,
  SERBIAN_CYRILLIC_LETTERS,
  SERBIAN_LATIN_DIACRITICS,
} from "@/lib/serbian/script";
import { toWindowsCharacters } from "./text";

/**
 * Recognises text whose bytes were read in the wrong character set, such as
 * "graÄ‘ani" or "Óãàøåí ïîæàð". Either the feed declares the wrong one, or the
 * publisher's own system stored some of its texts wrongly.
 */

const LETTERS = [...SERBIAN_CYRILLIC_LETTERS, ...SERBIAN_LATIN_DIACRITICS];
const SERBIAN_SIGNS = new Set([
  ...LETTERS,
  ...LETTERS.map((letter) => letter.toUpperCase()),
  ..."„“”‘’«»–—…",
]);

/** What UTF-8 becomes when it is read as an older character set: "Å¡" for "š". */
const MISREAD_UTF8 = new RegExp(
  ["windows-1250", "windows-1251", "windows-1252", "iso-8859-2"]
    .flatMap((label) => {
      const decoder = new TextDecoder(label);
      return [...SERBIAN_SIGNS].map((sign) =>
        toWindowsCharacters(decoder.decode(new TextEncoder().encode(sign))),
      );
    })
    // "Рј" for "м" is also how "Рјечник" begins, so two Serbian signs prove nothing.
    .filter((signs) => [...signs].some((sign) => !SERBIAN_SIGNS.has(sign)))
    .join("|"),
);
/**
 * "graðani", "mo¾e": letters of windows-1250 and iso-8859-2 read as windows-1252.
 * A footnote has ¹ after its word.
 */
const MISREAD_LATIN = /[æðÆ]|[¹¾]\p{Ll}/u;
/**
 * "poèetak", "vozaè", "kljuèno": è for č. French has it before a consonant and an e,
 * as in "scène", and Italian at the end of a word, after a consonant.
 */
const MISREAD_C = /[èÈ][aeiou]|[aeiou]è(?!\p{L})|è[^\P{L}aeiou]+[aiou]/iu;
/** "graрani": the same letters read as windows-1251. */
const CYRILLIC_INSIDE_LATIN = /[a-z][бгджзилљњпћфцчџш]|[бгджзилљњпћфцчџш][a-z]/i;
/** "gra?ani": letters that some system could not store. An address may have such a sign too. */
const LOST_LETTER = /(?<![^\s"„“(])\p{L}+\?+\p{Ll}/u;

export function looksMisencoded(text: string): boolean {
  const { letters, foreignLatin } = analyzeScript(text);
  return (
    MISREAD_UTF8.test(text) ||
    // Cyrillic letters of windows-1251 read as Latin ones; foreign names have only a few of them.
    foreignLatin > letters * 0.4 ||
    ((MISREAD_LATIN.test(text) || MISREAD_C.test(text)) && !/[čćđ]/i.test(text)) ||
    CYRILLIC_INSIDE_LATIN.test(text) ||
    LOST_LETTER.test(text)
  );
}
