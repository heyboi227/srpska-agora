import { personaOf } from "@/fixtures/news-posts";
import { storyAfter } from "@/fixtures/story-variants";
import { voiceOf } from "@/lib/context/persona";
import type { PostDraft } from "@/lib/domain/compose-post";
import type { CheckedStatement, ContentScript } from "@/lib/providers/types";
import { wordsInOtherDialect } from "@/lib/serbian/dialect";
import {
  allBut,
  evaluateChecker,
  summarizeChecker,
  type CheckerSample,
  type CheckerSummary,
} from "./news-summary";
import type { PostTask } from "./post-tasks";
import {
  averageTokens,
  mean,
  rate,
  type BarLine,
  type CallRecord,
  type TokenAverages,
} from "./summary";

/** Pure summary maths and the bar for `npm run eval:posts`. */

/** What came of one task, and what it cost. */
export interface PostSample {
  task: PostTask;
  /** "failed": the writer or the checker did not answer. */
  outcome: "published" | "stopped" | "failed";
  draft: PostDraft | null;
  /** The script the post would be stored under. */
  script: ContentScript | null;
  /** What code found wrong with the first draft. */
  firstCodes: string[];
  repaired: boolean;
  codes: string[];
  /** The checker's own words. */
  explanation: string | null;
  /** What it read out of the text before it decided. */
  statements?: CheckedStatement[];
  calls: CallRecord[];
}

export interface PostEvaluation {
  posts: PostSample[];
  checker: CheckerSample[];
}

interface Published {
  total: number;
  /** Nothing for the free checks to stop in the first draft. */
  firstPass: number;
  missing: string[];
}

export interface PostSummary {
  threads: Published;
  /** Those about later news included. */
  replies: Published;
  /** Replies that had later news to tell, and those of them that cite nothing of it. */
  later: { total: number; silent: string[] };
  published: number;
  /** Published in another script or dialect than the persona's. */
  wrongVoice: string[];
  /** How often each check stopped a first draft. */
  firstProblems: Record<string, number>;
  checker: CheckerSummary;
  costPerPostUsd: number;
  tokens: { threads: TokenAverages; replies: TokenAverages; checker: TokenAverages };
}

function citesLaterNews({ task, draft }: PostSample): boolean {
  const article = task.later && storyAfter(task.later).articles.at(-1);
  return draft?.citations.some(({ source }) => source === article?.id) ?? false;
}

function isInOwnVoice({ task, draft, script }: PostSample): boolean {
  const voice = voiceOf(personaOf(task.persona));
  const text = `${draft?.title ?? ""}\n${draft?.body ?? ""}`;
  return (
    script === voice.script &&
    (!voice.dialect || wordsInOtherDialect(text, voice.dialect).length === 0)
  );
}

export function summarizePosts({ posts, checker }: PostEvaluation): PostSummary {
  const isPublished = ({ outcome }: PostSample) => outcome === "published";
  const ids = (samples: PostSample[]) => samples.map(({ task }) => task.id);
  const publishedOf = (samples: PostSample[]): Published => ({
    total: samples.length,
    firstPass: samples.filter(({ draft, firstCodes }) => draft && firstCodes.length === 0)
      .length,
    missing: ids(samples.filter((sample) => !isPublished(sample))),
  });
  const callsOf = (samples: PostSample[]) =>
    samples.flatMap(({ calls }) => calls.filter(({ purpose }) => purpose !== "validation"));

  const published = posts.filter(isPublished);
  const replies = posts.filter(({ task }) => task.in);
  const openings = posts.filter(({ task }) => !task.in);
  const later = posts.filter(({ task }) => task.later);
  const firstProblems: Record<string, number> = {};
  for (const code of posts.flatMap(({ firstCodes }) => [...new Set(firstCodes)])) {
    firstProblems[code] = (firstProblems[code] ?? 0) + 1;
  }
  return {
    threads: publishedOf(openings),
    replies: publishedOf(replies),
    later: {
      total: later.length,
      silent: ids(later.filter((sample) => !isPublished(sample) || !citesLaterNews(sample))),
    },
    published: published.length,
    wrongVoice: ids(published.filter((sample) => !isInOwnVoice(sample))),
    firstProblems,
    checker: summarizeChecker(checker),
    costPerPostUsd: mean(
      published.map(({ calls }) => calls.reduce((sum, call) => sum + call.costUsd, 0)),
    ),
    tokens: {
      threads: averageTokens(callsOf(openings)),
      replies: averageTokens(callsOf(replies)),
      checker: averageTokens(
        [...posts, ...checker].flatMap(({ calls }) =>
          calls.filter(({ purpose }) => purpose === "validation"),
        ),
      ),
    },
  };
}

export const POST_BAR = {
  published: 0.9,
  /** One of the replies may leave the later news to somebody else. */
  silent: 1,
  costPerPostUsd: 0.0025,
} as const;

export function evaluatePostBar(summary: PostSummary): BarLine[] {
  const { threads, replies, later, published, wrongVoice, checker } = summary;
  const isPublishedShare = ({ total, missing }: Published) =>
    rate(total - missing.length, total) >= POST_BAR.published;
  return [
    {
      label: `at least 90 % of the threads are published (${allBut(threads.missing, threads.total)})`,
      pass: isPublishedShare(threads),
    },
    {
      label: `at least 90 % of the replies are published (${allBut(replies.missing, replies.total)})`,
      pass: isPublishedShare(replies),
    },
    {
      label: `all but one of the replies with later news cite it (${allBut(later.silent, later.total)})`,
      pass: later.total > POST_BAR.silent && later.silent.length <= POST_BAR.silent,
    },
    {
      label: `every published post is in the script and the dialect of its persona (${allBut(wrongVoice, published)})`,
      pass: published > 0 && wrongVoice.length === 0,
    },
    ...evaluateChecker("post", checker),
    {
      label: `a published post costs at most USD 0.0025 (USD ${summary.costPerPostUsd.toFixed(5)})`,
      pass: published > 0 && summary.costPerPostUsd <= POST_BAR.costPerPostUsd,
    },
  ];
}
