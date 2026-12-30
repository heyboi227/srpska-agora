import { normalizeForSearch } from "@/lib/serbian/normalize";

/**
 * Stories that stay a headline: the forum writes no note about them and does
 * not discuss them. The note writer names the reasons, and the words below
 * catch the plain cases whatever a model says.
 */

export const SENSITIVITIES = [
  /** People killed, injured, missing or attacked. */
  "victims",
  /** A child is part of the event. */
  "children",
  "suicide",
  /** The health of somebody who holds no public office. */
  "private_health",
  /** A named person arrested, suspected or charged, and not convicted. */
  "accused",
  /** An accusation nobody has proven; it stays a headline while one source carries it. */
  "accusation",
] as const;

export type Sensitivity = (typeof SENSITIVITIES)[number];

/**
 * How such words begin, without diacritics; "_" stands for a space. Only words
 * that seldom mean anything else are here. "Nestala" may be a girl or the
 * electricity and "povređen" a driver or a midfielder, so those are left to the
 * model, as is everything that takes more than a word to tell.
 */
const WORDS: readonly [Sensitivity, string][] = [
  [
    "victims",
    String.raw`
      pogin pogib nastrad stradao\b stradal stradanj izgubi(o|la|lo|li)_zivot bezivotn
      ubijen ubijan ubist ubic(a|e|u|om)\b ubi(o|la|li)\b usmrt usmrc izbode pucnjav ranjen
      te(sko|ze)_povredj zivotno_ugroz pretuc pretuk
      preminu umro\b umrl(a|i|ih)\b smrt(i|na|no|ni)?\b smrcu\b smrtonos utopi(o|la|li)\b utopljen
      zrtv zrtav silova zlostav femicid masakr otmic pedofil nestalima\b
    `,
  ],
  ["children", "malolet maloljet"],
  ["suicide", String.raw`samoubi sebi_zivot ruku_na_sebe obesi(o|la)\b`],
  [
    "accused",
    // "Priveden kraju" is a finished job, not an arrest.
    String.raw`
      uhaps uhics hapsen osumnjic optuzen optuzni pritvor lisen(a|i)?_slobode sa_slobode
      prive(den|la|li|o)(?!\S*_kraju)
    `,
  ],
];

const PATTERNS = WORDS.map(([reason, list]) => {
  const beginnings = list.trim().split(/\s+/).join("|").replaceAll("_", " ");
  return [reason, new RegExp(String.raw`\b(?:${beginnings})`)] as const;
});

/** The reasons that show in the publishers' own words, in either script. */
export function sensitiveWords(texts: readonly string[]): Sensitivity[] {
  // One line each: no expression reaches from one text into the next.
  const text = texts.map(normalizeForSearch).join("\n");
  return PATTERNS.filter(([, pattern]) => pattern.test(text)).map(([reason]) => reason);
}
