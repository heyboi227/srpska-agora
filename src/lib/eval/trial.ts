import { and, asc, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { parseConfig } from "@/lib/config/schema";
import type { DbOrTx } from "@/lib/db/client";
import {
  agentActions,
  articles,
  comments,
  communities,
  configRevisions,
  feedReads,
  personas,
  providerRequests,
  schedulerDecisions,
  schedulerRuns,
  sources,
  storyNotes,
  threads,
} from "@/lib/db/schema";
import { publicationTime } from "@/lib/news/dates";
import { POLITICS_COMMUNITY } from "@/lib/news/party-politics";
import {
  readVocabulary,
  unknownNames,
  unknownNumbers,
  type SourceText,
} from "@/lib/news/text-checks";
import type { DraftProblem } from "@/lib/providers/types";
import { loadNewsThreads, type NewsText } from "@/lib/queries/news-texts";
import { locateQuote, splitSentences } from "@/lib/serbian/sentences";

/**
 * What the forum made of the news while it was live, beside the texts it was
 * made from, so that a person can judge it. It holds publishers' texts, which
 * no page shows, and belongs only in a report on the owner's own machine.
 */

export interface TrialPeriod {
  from: Date;
  to: Date;
  /** Live mode is still on. */
  isRunning: boolean;
}

export interface TrialSource extends SourceText {
  id: string;
  /** What the report calls it beside a sentence; "A" is the oldest. */
  letter: string;
  url: string;
  /** When the forum first saw it. */
  readAt: Date;
  /** When the publisher last changed the text after that. */
  changedAt: Date | null;
}

/** A sentence, with the letters of the sources that it names. */
export interface Passage {
  text: string;
  sources: string[];
}

/** Something that readers could read. */
export interface TrialText {
  kind: "note" | NewsText["kind"];
  at: Date;
  author: string | null;
  title: string | null;
  paragraphs: Passage[][];
  /** What a note calls open. */
  unclear: string | null;
  /** What a summary rests on; it names its sources as a whole. */
  sources: string[];
  /** What stood there before a revision, oldest first. */
  earlierVersions: string[];
  /** Names and numbers of a sentence that its sources, as they read now, do not have. */
  doubts: string[];
}

export interface StoppedDraft {
  kind: (typeof agentActions.$inferSelect)["actionType"];
  at: Date;
  author: string | null;
  text: string;
  codes: string[];
  /** The words at fault, as far as code can name them. */
  details: string[];
  /** The checker's own words. */
  explanation: string | null;
}

export interface TrialStory {
  id: string;
  sources: TrialSource[];
  thread: { id: string; community: string; openedAt: Date; status: string } | null;
  /** Oldest first. */
  published: TrialText[];
  stopped: StoppedDraft[];
}

export interface TrialRecord {
  period: TrialPeriod;
  dailyLimitUsd: number;
  /** Whether the personas took sides in politics, or were neutral. */
  takesSides: boolean;
  /** Discussed ones first, and then those with the most texts. */
  stories: TrialStory[];
  /** Stories that the writer of the notes left a headline, and why. */
  headlines: { at: Date; publisher: string; title: string; labels: string[] }[];
  /** Threads in Politika that belong to no story: their texts rest on no source. */
  debates: { id: string; title: string; newTexts: number }[];
  /** New threads on other topics; their texts are not in the report. */
  otherThreads: number;
  /** What became of everything the scheduler planned, whatever it was about. */
  plans: { kind: string; outcome: string; code: string | null; count: number }[];
  /** The longest time in which the worker did not look for something to do. */
  longestSilence: Stretch;
  reading: {
    publisher: string;
    reads: number;
    newArticles: number;
    failures: { code: string; count: number }[];
    /** The longest time without a successful read. */
    longestGap: Stretch;
  }[];
  costs: { kind: string; calls: number; micros: number }[];
}

export interface Stretch {
  from: Date;
  to: Date;
}

/** The last time in live mode without a break, or null when there was none. */
export async function findLivePeriod(db: DbOrTx, now: Date): Promise<TrialPeriod | null> {
  const changes = await db
    .select({
      mode: sql<string>`${configRevisions.config} -> 'runtime' ->> 'mode'`,
      at: configRevisions.createdAt,
    })
    .from(configRevisions)
    .orderBy(asc(configRevisions.revision));
  const last = changes.findLastIndex(({ mode }) => mode === "live");
  const before = changes.findLastIndex(({ mode }, index) => index < last && mode !== "live");
  const [start, end] = [changes[before + 1], changes[last + 1]];
  if (last < 0 || !start) return null;
  return { from: start.at, to: end?.at ?? now, isRunning: !end };
}

const letterOf = (index: number): string =>
  (index < 26 ? "" : letterOf(Math.floor(index / 26) - 1)) +
  String.fromCharCode(65 + (index % 26));

/** The articles of a story with these ids. */
type Cited = (articleIds: Iterable<string>) => TrialSource[];

const lettersOf = (cited: readonly TrialSource[]) => cited.map(({ letter }) => letter);

function doubtsAbout(
  text: string,
  cited: readonly TrialSource[],
  alsoKnown: readonly string[] = [],
): string[] {
  const known = readVocabulary(cited, alsoKnown);
  return [...unknownNumbers(text, known), ...unknownNames(text, known)];
}

function readNote(note: typeof storyNotes.$inferSelect, cited: Cited): TrialText {
  const points = note.points.map(({ text, articleIds }) => ({ text, by: cited(articleIds) }));
  return {
    kind: "note",
    at: note.createdAt,
    author: null,
    title: null,
    paragraphs: points.map(({ text, by }) => [{ text, sources: lettersOf(by) }]),
    unclear: note.unclear,
    sources: [],
    earlierVersions: [],
    doubts: points.flatMap(({ text, by }) => doubtsAbout(text, by)),
  };
}

function readPost(post: NewsText, authors: readonly string[], cited: Cited): TrialText {
  const sentences = splitSentences(post.body);
  const support = sentences.map(() => new Set<string>());
  const doubts: string[] = [];
  const wholeText: string[] = [];
  for (const { articleId, sentence } of post.citations) {
    if (sentence === null) {
      wholeText.push(articleId);
      continue;
    }
    // A long sentence is stored without its end.
    const place = locateQuote(sentences, sentence.replace(/\s\S*…$/, ""));
    if (!place) doubts.push(sentence);
    for (let at = place?.from ?? 0; place && at <= place.to; at++) support[at]?.add(articleId);
  }
  const passages = sentences.map((text, at) => {
    const by = cited(support[at] ?? []);
    if (by.length > 0) doubts.push(...doubtsAbout(text, by, authors));
    return { text, sources: lettersOf(by) };
  });
  let next = 0;
  return {
    kind: post.kind,
    at: post.createdAt,
    author: post.author,
    title: post.title,
    paragraphs: post.body.split(/\n+/).flatMap((line) => {
      const from = next;
      next += splitSentences(line).length;
      return next > from ? [passages.slice(from, next)] : [];
    }),
    unclear: null,
    sources: lettersOf(cited(wholeText)),
    earlierVersions: post.earlierVersions,
    doubts,
  };
}

type ActionRow = typeof agentActions.$inferSelect;

function readStoppedDraft(action: ActionRow, author: string | null): StoppedDraft {
  const { title, body = "" } = action.payload as { title?: string; body?: string };
  const { problems = [], validator } = (action.gateReport ?? {}) as {
    problems?: DraftProblem[];
    validator?: { explanation?: string } | null;
  };
  return {
    kind: action.actionType,
    at: action.completedAt ?? action.createdAt,
    author,
    text: title ? `${title}\n${body}` : body,
    codes: action.decisionCodes,
    details: [...new Set(problems.flatMap(({ detail }) => detail ?? []))],
    explanation: validator?.explanation ?? null,
  };
}

const within = (column: AnyPgColumn, { from, to }: TrialPeriod) =>
  and(gte(column, from), lt(column, to));

/** Every story that the forum wrote about in the period, or tried to. */
async function loadTrialStories(db: DbOrTx, period: TrialPeriod): Promise<TrialStory[]> {
  const notes = await db
    .select()
    .from(storyNotes)
    .where(and(eq(storyNotes.status, "published"), within(storyNotes.createdAt, period)));
  const discussions = await loadNewsThreads(db, { openedSince: new Date(0) });
  const drafts = await db
    .select({ action: agentActions, author: personas.displayName })
    .from(agentActions)
    .leftJoin(personas, eq(personas.id, agentActions.personaId))
    .where(
      and(eq(agentActions.status, "quarantined"), within(agentActions.completedAt, period)),
    )
    .orderBy(asc(agentActions.completedAt));

  const storyOfThread = new Map(discussions.map(({ id, storyId }) => [id, storyId]));
  const stopped = Map.groupBy(drafts, ({ action: { actionType, targetId, threadId } }) =>
    actionType === "write_note" || actionType === "create_thread"
      ? targetId
      : (storyOfThread.get(threadId ?? "") ?? null),
  );
  const isNew = ({ createdAt }: NewsText) => createdAt >= period.from && createdAt < period.to;
  const storyIds = new Set([
    ...notes.map(({ storyId }) => storyId),
    ...discussions.filter(({ texts }) => texts.some(isNew)).map(({ storyId }) => storyId),
    ...[...stopped.keys()].filter((storyId) => storyId !== null),
  ]);
  const rows = await db
    .select({ article: articles, publisher: sources.publisherName })
    .from(articles)
    .innerJoin(sources, eq(sources.id, articles.sourceId))
    .where(inArray(articles.storyId, [...storyIds]))
    .orderBy(asc(articles.publishedAt), articles.id);

  const found = [...Map.groupBy(rows, ({ article }) => article.storyId ?? "")].map(
    ([id, members]): TrialStory => {
      const known = members.map(({ article, publisher }, index) => ({
        id: article.id,
        letter: letterOf(index),
        publisher,
        credit: article.originCredit,
        title: article.title,
        excerpt: article.excerpt,
        publishedAt: publicationTime(article),
        url: article.canonicalUrl,
        readAt: article.retrievedAt,
        changedAt: article.contentChangedAt,
      }));
      const cited: Cited = (articleIds) => {
        const wanted = new Set(articleIds);
        return known.filter((source) => wanted.has(source.id));
      };
      const thread = discussions.find(({ storyId }) => storyId === id) ?? null;
      const texts = thread?.texts ?? [];
      const authors = texts.flatMap(({ author }) => author ?? []);
      return {
        id,
        sources: known,
        thread,
        published: [
          ...notes.filter(({ storyId }) => storyId === id).map((note) => readNote(note, cited)),
          ...texts.filter(isNew).map((text) => readPost(text, authors, cited)),
        ].sort((a, b) => a.at.getTime() - b.at.getTime()),
        stopped: (stopped.get(id) ?? []).map(({ action, author }) =>
          readStoppedDraft(action, author),
        ),
      };
    },
  );
  return found.sort(
    (a, b) =>
      Number(b.thread !== null) - Number(a.thread !== null) ||
      b.published.length - a.published.length,
  );
}

async function loadHeadlines(
  db: DbOrTx,
  period: TrialPeriod,
): Promise<TrialRecord["headlines"]> {
  return db
    .selectDistinctOn([storyNotes.createdAt, storyNotes.id], {
      at: storyNotes.createdAt,
      labels: storyNotes.sensitivity,
      publisher: sources.publisherName,
      title: articles.title,
    })
    .from(storyNotes)
    .innerJoin(articles, eq(articles.storyId, storyNotes.storyId))
    .innerJoin(sources, eq(sources.id, articles.sourceId))
    .where(and(eq(storyNotes.status, "headline_only"), within(storyNotes.createdAt, period)))
    .orderBy(asc(storyNotes.createdAt), storyNotes.id, asc(articles.publishedAt));
}

async function loadDebates(db: DbOrTx, period: TrialPeriod): Promise<TrialRecord["debates"]> {
  const replies = db.$count(
    comments,
    and(eq(comments.threadId, threads.id), within(comments.createdAt, period)),
  );
  const found = await db
    .select({ id: threads.id, title: threads.title, openedAt: threads.createdAt, replies })
    .from(threads)
    .innerJoin(communities, eq(communities.id, threads.communityId))
    .where(and(eq(communities.slug, POLITICS_COMMUNITY), isNull(threads.storyId)))
    .orderBy(asc(threads.createdAt), threads.id);
  return found.flatMap(({ openedAt, replies, ...thread }) => {
    const isNew = openedAt >= period.from && openedAt < period.to;
    const newTexts = replies + Number(isNew);
    return newTexts > 0 ? [{ ...thread, newTexts }] : [];
  });
}

/** The longest stretch of the period without any of these moments, which are in order. */
function longestWithout(moments: readonly Date[], { from, to }: TrialPeriod): Stretch {
  const lengthOf = (stretch: Stretch) => stretch.to.getTime() - stretch.from.getTime();
  let longest: Stretch = { from, to: from };
  let last = from;
  for (const at of [...moments, to]) {
    const stretch = { from: last, to: at };
    if (lengthOf(stretch) > lengthOf(longest)) longest = stretch;
    last = at;
  }
  return longest;
}

async function loadReading(db: DbOrTx, period: TrialPeriod): Promise<TrialRecord["reading"]> {
  const rows = await db
    .select({
      publisher: sources.publisherName,
      at: feedReads.startedAt,
      code: feedReads.errorCode,
      newArticles: feedReads.itemsNew,
    })
    .from(feedReads)
    .innerJoin(sources, eq(sources.id, feedReads.sourceId))
    .where(within(feedReads.startedAt, period))
    .orderBy(asc(feedReads.startedAt));
  return [...Map.groupBy(rows, ({ publisher }) => publisher)].map(([publisher, reads]) => ({
    publisher,
    reads: reads.length,
    newArticles: reads.reduce((total, { newArticles }) => total + newArticles, 0),
    failures: [...Map.groupBy(reads, ({ code }) => code)].flatMap(([code, all]) =>
      code ? [{ code, count: all.length }] : [],
    ),
    longestGap: longestWithout(
      reads.filter(({ code }) => code === null).map(({ at }) => at),
      period,
    ),
  }));
}

export async function loadTrial(db: DbOrTx, period: TrialPeriod): Promise<TrialRecord> {
  const [revision] = await db
    .select({ config: configRevisions.config })
    .from(configRevisions)
    .where(sql`${configRevisions.config} -> 'runtime' ->> 'mode' = 'live'`)
    .orderBy(sql`${configRevisions.revision} desc`)
    .limit(1);
  const ticks = await db
    .select({ at: schedulerRuns.tickAt })
    .from(schedulerRuns)
    .where(within(schedulerRuns.tickAt, period))
    .orderBy(asc(schedulerRuns.tickAt));
  const others = await db.$count(
    threads,
    and(isNull(threads.storyId), within(threads.createdAt, period)),
  );
  const count = sql<number>`count(*)::int`;
  const spent = sql<number>`coalesce(sum(case
    when ${providerRequests.status} = 'ambiguous' then ${providerRequests.estimatedMicros}
    else ${providerRequests.actualMicros} end), 0)::int`;
  const config = parseConfig(revision?.config);
  return {
    period,
    dailyLimitUsd: config.budget.dailyVariableSpendLimit,
    takesSides: config.personas.takePoliticalSides,
    stories: await loadTrialStories(db, period),
    headlines: await loadHeadlines(db, period),
    debates: await loadDebates(db, period),
    otherThreads: others,
    plans: await db
      .select({
        kind: schedulerDecisions.kind,
        outcome: schedulerDecisions.outcome,
        code: schedulerDecisions.outcomeCode,
        count,
      })
      .from(schedulerDecisions)
      .where(within(schedulerDecisions.createdAt, period))
      .groupBy(
        schedulerDecisions.kind,
        schedulerDecisions.outcome,
        schedulerDecisions.outcomeCode,
      )
      .orderBy(schedulerDecisions.kind, schedulerDecisions.outcome, sql`${count} desc`),
    longestSilence: longestWithout(
      ticks.map(({ at }) => at),
      period,
    ),
    reading: await loadReading(db, period),
    costs: await db
      .select({
        kind: sql<string>`coalesce(${agentActions.actionType}::text, 'other')`,
        calls: count,
        micros: spent,
      })
      .from(providerRequests)
      .leftJoin(agentActions, eq(agentActions.actionKey, providerRequests.actionKey))
      .where(
        and(
          within(providerRequests.createdAt, period),
          sql`${providerRequests.status} <> 'rejected'`,
          sql`${providerRequests.origin} <> 'eval'`,
        ),
      )
      .groupBy(agentActions.actionType)
      .orderBy(sql`${spent} desc`),
  };
}
