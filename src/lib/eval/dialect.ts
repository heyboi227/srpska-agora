import { cyrillicToLatin } from "@/lib/serbian/transliterate";

/**
 * A small Ekavian/Ijekavian lexicon heuristic for the evaluation. It only
 * counts words it recognises, so text without any of them is "unknown" and
 * is left out of the adherence rate instead of counting as a pass or a fail.
 */

/**
 * The same word in both dialects, the Ekavian form first. Forms that both share
 * say nothing: "vreme" and "vrijeme", but "vremenu" in either.
 */
const WORD_PAIRS = `
  vreme/vrijeme mleko/mlijeko mleka/mlijeka mleku/mlijeku
  dete/dijete deteta/djeteta detetu/djetetu deca/djeca dece/djece deci/djeci decu/djecu
  reka/rijeka reke/rijeke reku/rijeku rekom/rijekom
  lep/lijep lepa/lijepa lepo/lijepo lepe/lijepe lepi/lijepi
  svet/svijet sveta/svijeta svetu/svijetu svetom/svijetom
  beo/bijel bela/bijela belo/bijelo beli/bijeli
  mesto/mjesto mesta/mjesta mestu/mjestu umesto/umjesto
  reč/riječ reči/riječi verovatno/vjerovatno veruje/vjeruje veruju/vjeruju
  hteo/htio hteli/htjeli videli/vidjeli živeli/živjeli
  gde/gdje ovde/ovdje negde/negdje nigde/nigdje uvek/uvijek pre/prije posle/poslije
  čovek/čovjek čoveka/čovjeka čoveku/čovjeku deo/dio cela/cijela celo/cijelo celu/cijelu
  cena/cijena cene/cijene cenu/cijenu promena/promjena promene/promjene promenu/promjenu
  rešenje/rješenje rešenja/rješenja unapred/unaprijed savet/savjet zahtev/zahtjev
  nedelja/nedjelja nedelje/nedjelje nedelju/nedjelju
`
  .trim()
  .split(/\s+/)
  .map((pair) => pair.normalize("NFC").split("/"));

const EKAVIAN = new Set(WORD_PAIRS.map(([word]) => word));
const IJEKAVIAN = new Set(WORD_PAIRS.map(([, word]) => word));

export type Dialect = "ekavian" | "ijekavian";
export type DialectReading = "ekavian" | "ijekavian" | "mixed" | "unknown";
export type DialectAdherence = "match" | "mismatch" | "not_assessable";

export interface DialectDetection {
  ekavian: number;
  ijekavian: number;
  reading: DialectReading;
}

/** Lower-case Latin words; Cyrillic is transliterated first. */
function words(text: string): string[] {
  return cyrillicToLatin(text.normalize("NFC"))
    .toLowerCase()
    .split(/[^a-zčćžšđ]+/u)
    .filter(Boolean);
}

export function detectDialect(text: string): DialectDetection {
  let ekavian = 0;
  let ijekavian = 0;
  for (const word of words(text)) {
    if (EKAVIAN.has(word)) ekavian += 1;
    if (IJEKAVIAN.has(word)) ijekavian += 1;
  }
  const reading: DialectReading =
    ekavian === 0 && ijekavian === 0
      ? "unknown"
      : ekavian > 0 && ijekavian > 0
        ? "mixed"
        : ekavian > 0
          ? "ekavian"
          : "ijekavian";
  return { ekavian, ijekavian, reading };
}

/** Reads "ekavica"/"ijekavica" (and Cyrillic or English spellings) from the persona's notes. */
export function expectedDialect(vocabularyNotes: string): Dialect | null {
  const text = cyrillicToLatin(vocabularyNotes).toLowerCase();
  if (/ijekav/.test(text)) return "ijekavian";
  if (/ekav/.test(text)) return "ekavian";
  return null;
}

export function dialectAdherence(
  expected: Dialect | null,
  detection: DialectDetection,
): DialectAdherence {
  if (!expected || detection.reading === "unknown") return "not_assessable";
  return detection.reading === expected ? "match" : "mismatch";
}
