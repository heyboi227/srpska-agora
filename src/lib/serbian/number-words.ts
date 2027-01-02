import { cyrillicToLatin } from "./transliterate";

/**
 * Numbers that are written out, from two to ninety-nine: "četiri godine", "двадесет и пет
 * дана". "Jedan" is as often no number, and "sto" and "hiljadu" are ways of speaking.
 */

/** Only behind another number: "dvadeset jedna". */
const ONE = "jedan|jedna|jedno|jednu|jedne|jednog";
const ONES = ["dva|dve|dvije", "tri", "četiri", "pet", "šest", "sedam", "osam", "devet"];
const TEENS =
  "deset jedanaest dvanaest trinaest četrnaest petnaest šesnaest sedamnaest osamnaest devetnaest".split(
    " ",
  );
const TENS =
  "dvadeset trideset četrdeset pedeset šezdeset sedamdeset osamdeset devedeset".split(" ");
const HUNDREDS =
  "sto dvesta dvjesta trista četiristo petsto šeststo sedamsto osamsto devetsto".split(" ");
/** As they begin a longer word: "četvorogodišnji". */
const PREFIXES = "dvo tro četvoro|četvero peto šesto sedmo osmo deveto deseto".split(" ");

const WORTH = new Map(
  [
    [ONE, 1] as const,
    ...ONES.map((words, i) => [words, i + 2] as const),
    ...TEENS.map((words, i) => [words, i + 10] as const),
    ...TENS.map((words, i) => [words, (i + 2) * 10] as const),
    ...PREFIXES.map((words, i) => [words, i + 2] as const),
  ].flatMap(([words, worth]) => words.split("|").map((word) => [word, worth] as const)),
);
const worthOf = (word = "") => WORTH.get(word.toLowerCase()) ?? 0;

/** The end of a longer number, such as "sto dvadeset", is none of its own. */
const IS_WHOLE = String.raw`(?<!\p{L})(?<!(?<!\p{L})(?:${[...HUNDREDS, ...TENS].join("|")})\s+(?:i\s+)?)`;
/** "Dvadeset", "dvadeset i pet", "petnaestak", "tri", "dva i po". */
const NUMBER = String.raw`${IS_WHOLE}(?:(?<tens>${TENS.join("|")})(?:ak|\s+(?:i\s+)?(?<ones>${[ONE, ...ONES].join("|")}))?|(?<teens>${TEENS.join("|")})(?:ak)?|(?<alone>${ONES.join("|")}))(?<half>\s+i\s+po)?(?!\p{L})`;
/** What a wrong number would make a wrong report of: lengths of a day and more, shares, sums. */
const UNIT = String.raw`(?:dana|nedj?elj[ea]|sedmic[ea]|mj?esec[ai]|sezon[ea]|godin[ea]|decenij[ea]|vi?j?ek(?:a|ova)|odsto|posto|procen(?:ta|ata)|evra|dinara|(?<times>hiljad[ea]|miliona|milijard[ei]))(?!\p{L})`;
/** "Tri meseca", "dve i po godine", "pet radnih dana". */
const AMOUNT = new RegExp(
  String.raw`${NUMBER}(?:\s+(?!hiljad|milion|milijard)\p{L}+)?\s+${UNIT}`,
  "giu",
);
const COMPOUND = new RegExp(
  String.raw`(?<!\p{L})(?<prefix>${PREFIXES.join("|")})(?:dnevn|nedj?eljn|sedmičn|mj?esečn|godišnj|decenijsk)\p{L}+`,
  "giu",
);
const TIMES: readonly [string, number][] = [
  ["hiljad", 1e3],
  ["milion", 1e6],
  ["milijard", 1e9],
];

type Groups = Record<string, string | undefined>;
const numberOf = ({ tens, ones, teens, alone, prefix, half }: Groups) =>
  [tens, ones, teens, alone, prefix].reduce((sum, word) => sum + worthOf(word), half ? 0.5 : 0);

/** Every number in words, whatever it counts: 3 in "trodnevni" too. */
export function numbersInWords(text: string): number[] {
  const latin = cyrillicToLatin(text);
  return [...latin.matchAll(new RegExp(NUMBER, "giu")), ...latin.matchAll(COMPOUND)].map(
    ({ groups = {} }) => numberOf(groups),
  );
}

export interface Amount {
  /** In Latin script: "četiri godine". */
  words: string;
  /** 4, and the same with its thousands or millions: 4 and 4,000. */
  values: number[];
}

/** Lengths of time, shares and sums in words. Hours and things that one can count are left out. */
export function amountsInWords(text: string): Amount[] {
  const latin = cyrillicToLatin(text);
  return [...latin.matchAll(AMOUNT), ...latin.matchAll(COMPOUND)].map(
    ({ 0: words, groups = {} }) => {
      const number = numberOf(groups);
      const unit = groups.times?.toLowerCase() ?? "";
      const times = TIMES.find(([name]) => unit.startsWith(name))?.[1] ?? 1;
      return { words, values: [number, number * times] };
    },
  );
}
