import { withoutQuotations } from "./other-script";
import { cyrillicToLatin } from "./transliterate";

/**
 * Tells Ekavian from Ijekavian by the words that differ. It only counts words
 * it knows, so a text without any of them is "unknown" and proves nothing.
 */

/**
 * The same word in both dialects, the Ekavian form first. Forms that both share
 * say nothing: "vreme" and "vrijeme", but "vremenu" in either. The same goes for
 * forms with another meaning in the other dialect, such as "sveta".
 */
const WORD_PAIRS = `
  vreme/vrijeme mleko/mlijeko mleka/mlijeka mleku/mlijeku
  dete/dijete deteta/djeteta detetu/djetetu deca/djeca dece/djece deci/djeci decu/djecu
  reka/rijeka reke/rijeke reku/rijeku rekom/rijekom sneg/snijeg
  lep/lijep lepa/lijepa lepo/lijepo lepe/lijepe lepi/lijepi svet/svijet
  beo/bijel bela/bijela belo/bijelo beli/bijeli
  mesto/mjesto mesta/mjesta mestu/mjestu umesto/umjesto
  reč/riječ reči/riječi verovatno/vjerovatno veruje/vjeruje veruju/vjeruju verujem/vjerujem
  hteo/htio hteli/htjeli videli/vidjeli videti/vidjeti živeli/živjeli voleo/volio volela/voljela
  sme/smije smem/smijem ume/umije umem/umijem razume/razumije razumem/razumijem
  gde/gdje ovde/ovdje negde/negdje nigde/nigdje uvek/uvijek pre/prije posle/poslije
  čovek/čovjek čoveka/čovjeka čoveku/čovjeku deo/dio ceo/cio cela/cijela celo/cijelo celu/cijelu
  dve/dvije obe/obje vredi/vrijedi vrednost/vrijednost primer/primjer bes/bijes
  cena/cijena cene/cijene cenu/cijenu promena/promjena promene/promjene promenu/promjenu
  promeni/promijeni promeniti/promijeniti menja/mijenja menjaju/mijenjaju
  zamena/zamjena zamenu/zamjenu smena/smjena smenu/smjenu mera/mjera mere/mjere meru/mjeru
  rešenje/rješenje rešenja/rješenja unapred/unaprijed savet/savjet zahtev/zahtjev
  proveri/provjeri proveriti/provjeriti mesec/mjesec meseca/mjeseca
  nedelja/nedjelja nedelje/nedjelje nedelju/nedjelju
`
  .trim()
  .split(/\s+/)
  .map((pair) => pair.normalize("NFC").split("/"));

const EKAVIAN = new Set(WORD_PAIRS.map(([word]) => word));
const IJEKAVIAN = new Set(WORD_PAIRS.map(([, word]) => word));

export type Dialect = "ekavian" | "ijekavian";
export type DialectAdherence = "match" | "mismatch" | "not_assessable";

/** The words of a text that belong to one dialect alone. */
export type DialectWords = Record<Dialect, string[]>;

/** Words in Latin script. Names and quotations are left out: they keep their own dialect. */
function ownWords(text: string): string[] {
  const latin = cyrillicToLatin(withoutQuotations(text.normalize("NFC")));
  // The first word of a sentence has its capital from there.
  const prose = latin.replace(/(?:^|[.!?:]\s|\n)\s*\p{Lu}/gu, (start) => start.toLowerCase());
  return (prose.match(/\p{L}+/gu) ?? []).filter((word) => word === word.toLowerCase());
}

export function dialectWords(text: string): DialectWords {
  const words = ownWords(text);
  return {
    ekavian: words.filter((word) => EKAVIAN.has(word)),
    ijekavian: words.filter((word) => IJEKAVIAN.has(word)),
  };
}

/** Reads "ekavica"/"ijekavica" (and Cyrillic or English spellings) from the persona's notes. */
export function expectedDialect(vocabularyNotes: string): Dialect | null {
  const text = cyrillicToLatin(vocabularyNotes).toLowerCase();
  if (/ijekav/.test(text)) return "ijekavian";
  if (/ekav/.test(text)) return "ekavian";
  return null;
}

/**
 * The words of the other dialect, once a text has more of them than of its own.
 * Fewer can come from a name or a quotation that nothing marks as one.
 */
export function wordsInOtherDialect(text: string, own: Dialect): string[] {
  const found = dialectWords(text);
  const others = found[own === "ekavian" ? "ijekavian" : "ekavian"];
  return others.length > found[own].length ? others : [];
}

/** For a measurement. One word of the other dialect is enough to miss. */
export function dialectAdherence(expected: Dialect | null, text: string): DialectAdherence {
  const found = dialectWords(text);
  if (!expected || found.ekavian.length + found.ijekavian.length === 0) return "not_assessable";
  const others = found[expected === "ekavian" ? "ijekavian" : "ekavian"];
  return others.length === 0 ? "match" : "mismatch";
}
