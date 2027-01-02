import type { EvidencedClaim, FactItem, QuotedCitation } from "@/lib/providers/types";
import { locateQuote, splitSentences } from "@/lib/serbian/sentences";
import { cyrillicToLatin } from "@/lib/serbian/transliterate";
import { findPeople, isEverydayName, nameKeys, type KnownNames } from "./names";
import { sensitiveWords } from "./sensitivity";
import {
  findLink,
  readVocabulary,
  unknownAmounts,
  unknownNames,
  unknownNumbers,
  wordsOf,
  type SourceText,
} from "./text-checks";

/**
 * Compares a post with the facts its author was given, without a model. A
 * citation names the sentence it supports, and that sentence has to stand in
 * the post and find its names and numbers in the source.
 *
 * Posts about news must do more: whoever is named there is named in a cited
 * sentence, and nothing appears that neither the report nor the thread mentions.
 * As with the notes, a true name with a wrong deed passes here and is left to
 * the paid check.
 */

export type PostProblemCode =
  | "citation_not_in_text"
  | "number_not_in_sources"
  | "name_not_in_sources"
  | "outdated_sentence"
  | "no_citation"
  | "person_without_source"
  | "unknown_name"
  | "unknown_number"
  | "link_in_post"
  | "sensitive_words";

export interface PostProblem {
  code: PostProblemCode;
  /** The words at fault. They come from the model, so they stay data. */
  detail?: string;
}

export interface PostText {
  /** Only for a thread's opening post. */
  title?: string;
  body: string;
  /** Sentences of the body, each with the ids of the facts that support it. */
  claims: readonly EvidencedClaim[];
  /** Sentences that a revision keeps although none of their facts is left. */
  outdated?: readonly string[];
}

/** What a post about news may mention besides the facts of its story. */
export interface NewsThread {
  /** What the note calls open. */
  unclear: string | null;
  /** Everything said in the thread so far, its title included. */
  texts: readonly string[];
  /** Display names of its authors, the writer's own among them. */
  authors: readonly string[];
  /** What the writer may bring in about politics, from `knownPolitics`. */
  politics: readonly string[];
}

/** Two at most: an ordinal such as "28." can look like the end of a sentence. */
const MAX_QUOTED_SENTENCES = 2;
/** "Dve ulice" and "u 20 časova" need no source; statistics and sums of money do. */
const STATISTIC =
  /\d+(?:[.,]\d+)*(?=\s*(?:%|odsto|posto|procen|hiljad|milion|milijard|din|rsd|evr|eur|€))|\d{1,3}(?:\.\d{3})+|\d+,\d+|\d{3,}/giu;
const YEAR = /^(?:1\d|20)\d\d$/;

const list = (words: readonly string[]) => [...new Set(words)].join(", ");

const sourceTextOf = ({ publisher, title, summary, publishedAt }: FactItem): SourceText => ({
  publisher,
  credit: null,
  title: title ?? "",
  excerpt: summary,
  publishedAt,
});

/** Where a quotation stands, unless it is too long to be one sentence. */
function locateClaim(sentences: readonly string[], quote: string) {
  const at = locateQuote(sentences, quote);
  return at && at.to - at.from < MAX_QUOTED_SENTENCES ? at : null;
}

/**
 * The sentence a citation supports, as it stands in the post, whatever the
 * model made of it when it copied. Null when the post holds no such sentence.
 */
export function findClaimedSentence(body: string, quote: string): string | null {
  const sentences = splitSentences(body);
  const at = locateClaim(sentences, quote);
  return at && sentences.slice(at.from, at.to + 1).join(" ");
}

/** The sentences that rest on sources, as they stand in the post, each with all of its sources. */
export function readClaims(
  body: string,
  citations: readonly QuotedCitation[],
): EvidencedClaim[] {
  const claims = new Map<string, Set<string>>();
  for (const { source, sentence } of citations) {
    const text = findClaimedSentence(body, sentence) ?? sentence;
    claims.set(text, (claims.get(text) ?? new Set()).add(source));
  }
  return [...claims].map(([text, ids]) => ({ text, evidenceIds: [...ids] }));
}

/** Everything wrong with a post's facts that can be told without a model. */
export function checkPost(
  { title, body, claims, outdated = [] }: PostText,
  facts: readonly FactItem[],
  news?: NewsThread,
): PostProblem[] {
  const problems: PostProblem[] = [];
  const add = (code: PostProblemCode, words: readonly string[]) => {
    if (words.length > 0) problems.push({ code, detail: list(words) });
  };

  const sentences = splitSentences(body);
  const citedFacts = new Map<number, Set<string>>();
  for (const { text, evidenceIds } of claims) {
    const at = locateClaim(sentences, text);
    if (!at) add("citation_not_in_text", [text]);
    for (let i = at?.from ?? 0; at && i <= at.to; i++) {
      citedFacts.set(i, new Set([...(citedFacts.get(i) ?? []), ...evidenceIds]));
    }
  }
  for (const [index, ids] of citedFacts) {
    const cited = facts.filter(({ id }) => ids.has(id)).map(sourceTextOf);
    const known = readVocabulary(cited, news?.authors);
    add("number_not_in_sources", unknownNumbers(sentences[index] ?? "", known));
    add("name_not_in_sources", unknownNames(sentences[index] ?? "", known));
  }
  add("outdated_sentence", outdated);
  if (!news) return problems;

  if (title !== undefined && citedFacts.size === 0) problems.push({ code: "no_citation" });
  const uncited = sentences.filter((_, index) => !citedFacts.has(index));
  const headline = title ?? "";

  const known = readVocabulary(facts.map(sourceTextOf), [
    news.unclear ?? "",
    ...news.texts,
    ...news.authors,
    ...news.politics,
  ]);
  add(
    "unknown_name",
    [headline, ...uncited]
      .flatMap((text) => unknownNames(text, known))
      .filter((name) => !isEverydayName(name)),
  );
  const statistics = uncited
    .flatMap((text) => cyrillicToLatin(text).match(STATISTIC) ?? [])
    .filter((number) => !YEAR.test(number));
  add("unknown_number", [
    ...unknownNumbers([headline, ...statistics].join(" "), known),
    ...uncited.flatMap((text) => unknownAmounts(text, known)),
  ]);

  // The title carries no citation of its own: the body has to support it.
  const names = readNames(facts, news);
  const supported = nameKeys(
    [...citedFacts.keys()].flatMap((index) => wordsOf(sentences[index] ?? "")),
  );
  const people = [
    ...uncited.flatMap((text) => findPeople(wordsOf(text), names)),
    ...findPeople(wordsOf(headline), names).filter((person) =>
      [...nameKeys(person)].every((key) => !supported.has(key)),
    ),
  ];
  add(
    "person_without_source",
    people.map((person) => person.map(({ raw }) => raw).join(" ")),
  );

  const publishers = facts.map(({ publisher }) => publisher);
  const text = [headline, body].join("\n");
  // A publisher can have the name of its site.
  const link = findLink(publishers.reduce((rest, name) => rest.replaceAll(name, " "), text));
  if (link) add("link_in_post", [link]);
  add("sensitive_words", sensitiveWords([headline, body]));
  return problems;
}

/** Who is in the news, and who only reports it or talks about it. */
function readNames(facts: readonly FactItem[], news: NewsThread): KnownNames {
  const publishers = nameKeys(facts.flatMap(({ publisher }) => wordsOf(publisher)));
  const peopleIn = (texts: readonly string[]) =>
    texts.flatMap((text) =>
      findPeople(wordsOf(text), { people: new Set(), others: publishers }),
    );
  const inTheNews = peopleIn(facts.map(({ summary }) => summary));
  // Politicians are known by their surnames, and still belong here only with a source.
  const politicians = peopleIn(news.politics).flatMap((person) => person.slice(-1));
  return {
    people: nameKeys([...inTheNews.flat(), ...politicians]),
    others: new Set([...publishers, ...nameKeys(news.authors.flatMap(wordsOf))]),
  };
}
