import { normalizeForSearch } from "@/lib/serbian/normalize";
import { cyrillicToLatin } from "@/lib/serbian/transliterate";
import { OTHER_OUTLETS, SOURCE_REGISTRY } from "./registry";

/**
 * How many independent sources carry a story. Articles count as one source when
 * one owner published them, when they credit the same agency or each other, or
 * when their wording is nearly the same. In doubt the count is lower: calling a
 * copy a confirmation would mislead readers.
 */

export interface ArticleOrigin {
  sourceId: string;
  publisher: string;
  ownershipGroup: string | null;
  originCredit: string | null;
  title: string;
  excerpt: string;
}

/** Credits that name nobody in particular. */
const UNNAMED: ReadonlySet<string> = new Set(["redakcija", "agencije", "izvor", "mediji"]);

/** Agencies as a text names them: "prenosi Beta", "za Tanjug". "AP Vojvodina" is a province. */
const AGENCIES: readonly [name: string, pattern: RegExp][] = [
  ["beta", /(?<!\p{L})Bet(?:a|e|i|u|om)(?!\p{L})/u],
  ["tanjug", /(?<!\p{L})Tanjug/u],
  ["fonet", /(?<!\p{L})FoNet/iu],
  ["rojters", /(?<!\p{L})(?:Rojters|Reuters)/iu],
  ["afp", /(?<!\p{L})AFP(?!\p{L})/u],
  ["ap", /(?<!\p{L})AP(?!\p{L})(?!\s+(?:Vojvodin|Kosov))/u],
  ["dpa", /(?<!\p{L})DPA(?!\p{L})/u],
  ["tass", /(?<!\p{L})TASS(?!\p{L})/u],
];

/** Who owns an outlet, by the name others credit it with. */
const OWNERS: ReadonlyMap<string, string> = new Map(
  [
    ...SOURCE_REGISTRY.flatMap(({ publisherName, slug, ownershipGroup }) =>
      ownershipGroup
        ? [publisherName, slug].map((name) => [name, ownershipGroup] as const)
        : [],
    ),
    ...OTHER_OUTLETS.map(({ name, ownershipGroup }) => [name, ownershipGroup] as const),
  ].map(([name, owner]) => [normalizeForSearch(name), owner]),
);

/** Everybody an article goes back to: its publisher, the owner, and whom it credits. */
function originsOf(article: ArticleOrigin): Set<string> {
  const publisher = normalizeForSearch(article.publisher);
  const credit = article.originCredit ?? "";
  const credited = credit
    .split(/[,;/|+&]|\s+i\s+/u)
    .map(normalizeForSearch)
    .filter((name) => name.length > 1 && !UNNAMED.has(name));
  const text = cyrillicToLatin([credit, article.title, article.excerpt].join("\n"));
  const agencies = AGENCIES.filter(([, pattern]) => pattern.test(text)).map(([name]) => name);
  const names = [publisher, ...credited, ...agencies];
  return new Set([
    `source ${article.sourceId}`,
    ...(article.ownershipGroup ? [`owner ${article.ownershipGroup}`] : []),
    ...names.map((name) => (OWNERS.has(name) ? `owner ${OWNERS.get(name)}` : `name ${name}`)),
  ]);
}

const PHRASE_WORDS = 3;
/** The part of the shorter text whose three-word phrases must also be in the other. */
const SAME_TEXT_SHARE = 0.5;
/** Two short headlines can share a phrase or two by chance. */
const MIN_SHARED_PHRASES = 4;

function phrasesOf(article: ArticleOrigin): Set<string> {
  const words = normalizeForSearch(`${article.title} ${article.excerpt}`).split(" ");
  const phrases = new Set<string>();
  for (let i = 0; i + PHRASE_WORDS <= words.length; i += 1) {
    phrases.add(words.slice(i, i + PHRASE_WORDS).join(" "));
  }
  return phrases;
}

const countShared = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  [...a].filter((value) => b.has(value)).length;

function isSameText(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  const shared = countShared(a, b);
  return shared >= MIN_SHARED_PHRASES && shared >= Math.min(a.size, b.size) * SAME_TEXT_SHARE;
}

export function countIndependentSources(articles: readonly ArticleOrigin[]): number {
  // Most stories have one article, and every page counts all of them.
  if (articles.length <= 1) return articles.length;
  let groups: { origins: Set<string>; phrases: Set<string> }[][] = [];
  for (const article of articles) {
    const entry = { origins: originsOf(article), phrases: phrasesOf(article) };
    const isLinked = (group: (typeof groups)[number]) =>
      group.some(
        (other) =>
          countShared(entry.origins, other.origins) > 0 ||
          isSameText(entry.phrases, other.phrases),
      );
    // One article can connect groups that had nothing in common before.
    const linked = groups.filter(isLinked);
    groups = [...groups.filter((group) => !linked.includes(group)), [entry, ...linked.flat()]];
  }
  return groups.length;
}
