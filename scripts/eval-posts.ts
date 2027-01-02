import { personaOf } from "@/fixtures/news-posts";
import type { AgoraConfig } from "@/lib/config/schema";
import { speakerOf } from "@/lib/context/persona";
import { describeFailure } from "@/lib/db/client";
import {
  gateInputFor,
  judgePost,
  writePost,
  type CorrectDraft,
  type JudgedPost,
} from "@/lib/domain/compose-post";
import { excerpt } from "@/lib/domain/text";
import {
  describeChecker,
  describeTokens,
  listOf,
  printSummary,
  progressLog,
  saveReport,
  withBench,
  type Bench,
} from "@/lib/eval/bench";
import type { CheckerSample } from "@/lib/eval/news-summary";
import {
  answeredPost,
  briefOf,
  framePost,
  handWrittenPosts,
  planPosts,
  storyOf,
  type PostTask,
  type WrittenPost,
} from "@/lib/eval/post-tasks";
import {
  evaluatePostBar,
  summarizePosts,
  type PostEvaluation,
  type PostSample,
  type PostSummary,
} from "@/lib/eval/posts";
import { countedProviders, StopRun } from "@/lib/eval/runner";
import type { CallRecord } from "@/lib/eval/summary";
import { lacksVerdict } from "@/lib/gates/publication-gate";
import { readClaims } from "@/lib/news/post-checks";
import type { CheckedStatement, EvidencedClaim } from "@/lib/providers/types";

/**
 * Posts evaluation: do the personas say about the news only what the forum's
 * own note reports, cite it, and keep to their own script and dialect? It runs
 * the same steps as the services on invented stories and stores no post.
 * `--dry-run` uses the mock providers at zero cost; otherwise the OpenAI key is
 * required and `--max-usd` caps the spending.
 */

async function writeSample(
  { config, runner, providers, runId }: Bench,
  task: PostTask,
): Promise<PostSample> {
  const calls: CallRecord[] = [];
  const { generation, validation: validator } = countedProviders(runner, providers, calls);
  const { request, names, setting, discussion, now } = framePost(
    task,
    config,
    `eval:${runId}:${task.id}`,
  );
  let firstCodes: string[] = [];
  let repaired = false;
  const correct: CorrectDraft = async (draft, why) => {
    firstCodes = why.problems.map(({ code }) => code);
    if (config.runtime.maxPaidContentRepairs < 1) return null;
    const corrected = await writePost(generation, request, names, { draft, why }).catch(
      () => null,
    );
    repaired = corrected !== null;
    return corrected;
  };
  let judged: JudgedPost | null = null;
  let failure = "";
  try {
    judged = await judgePost(
      await writePost(generation, request, names),
      async (draft) => gateInputFor(draft, setting, discussion.brief.facts),
      correct,
      { config, validator, now },
    );
  } catch (error) {
    failure = error instanceof Error ? error.message : "unknown error";
  }
  // A post survives a failed correction or check, so an early end shows only here.
  if (runner.stoppedReason) throw new StopRun(runner.stoppedReason);
  const { draft = null, report } = judged ?? {};
  const outcome = report?.outcome === "pass" ? "published" : "stopped";
  return {
    task,
    outcome: report && !lacksVerdict(report.codes) ? outcome : "failed",
    draft,
    script: report?.script ?? null,
    firstCodes,
    repaired,
    codes: report?.codes ?? [failure],
    explanation: report?.validator?.explanation ?? null,
    statements: report?.validator?.statements,
    calls,
  };
}

async function checkSample(
  { config, runner, providers, runId }: Bench,
  { id, isCorrect, task, draft }: WrittenPost,
): Promise<CheckerSample> {
  const calls: CallRecord[] = [];
  const { validation: validator } = countedProviders(runner, providers, calls);
  const { setting, discussion, now } = framePost(task, config, `eval:${runId}:${id}`);
  const { report } = await judgePost(
    draft,
    async (post) => gateInputFor(post, setting, discussion.brief.facts),
    undefined,
    { config, validator, now },
  );
  if (runner.stoppedReason) throw new StopRun(runner.stoppedReason);
  return {
    id,
    isCorrect,
    passed: report.outcome === "pass",
    codes: report.codes,
    explanation: report.validator?.explanation ?? null,
    statements: report.validator?.statements,
    calls,
  };
}

async function runAll(bench: Bench): Promise<PostEvaluation> {
  const tasks = planPosts();
  const written = handWrittenPosts(bench.config);
  const results: PostEvaluation = { posts: [], checker: [] };
  const log = progressLog(bench, tasks.length + written.length);
  try {
    for (const task of tasks) {
      const sample = await writeSample(bench, task);
      results.posts.push(sample);
      log(task.id, sample.outcome);
    }
    for (const post of written) {
      const sample = await checkSample(bench, post);
      results.checker.push(sample);
      log(sample.id, sample.passed ? "passed" : "stopped");
    }
  } catch (error) {
    if (!(error instanceof StopRun)) throw error;
  }
  return results;
}

const describeClaim = ({ text, evidenceIds }: EvidencedClaim) =>
  `${text} (${evidenceIds.join(", ")})`;

/** How the checker read a text that it judged wrongly, or stopped. */
const describeStatements = (statements: readonly CheckedStatement[] = []) =>
  statements.map(
    ({ statement, evidence, match }) => `  ${match}: ${statement} (${listOf(evidence)})`,
  );

function describePost({ task, outcome, draft, ...sample }: PostSample, config: AgoraConfig) {
  const { id, persona, later } = task;
  const takesSides = config.personas.takePoliticalSides;
  const nameOf = (slug: string, name = personaOf(slug).displayName) => {
    const { side } = speakerOf(personaOf(slug), { takesSides });
    return side ? `${name}, ${side}` : name;
  };
  const correction = sample.repaired ? `, corrected after ${listOf(sample.firstCodes)}` : "";
  const lines = ["", `[${id}] ${nameOf(persona, persona)}: ${outcome}${correction}`];
  const add = (label: string, text: string) => lines.push(`  ${label}: ${text}`);
  const answered = answeredPost(task);
  if (answered) add(`answers ${nameOf(answered.persona)}`, excerpt(answered.body, 200));
  if (later) add("later news", `${later.source.title}. ${later.text}`);
  if (draft) {
    if (draft.title) add("title", draft.title);
    lines.push(...draft.body.split(/\n+/).map((paragraph) => `    ${paragraph}`));
    for (const claim of readClaims(draft.body, draft.citations)) {
      add("cited", describeClaim(claim));
    }
  }
  if (outcome !== "published") {
    add("codes", listOf(sample.codes));
    if (sample.explanation) add("checker", sample.explanation);
    lines.push(
      ...describeStatements(sample.statements?.filter(({ match }) => match !== "same")),
    );
  }
  return lines;
}

/** Story by story, what is reported and what the personas made of it, for a person to read. */
function readable({ posts, checker }: PostEvaluation, config: AgoraConfig): string {
  const lines: string[] = [];
  for (const [of, samples] of Map.groupBy(posts, ({ task }) => task.of)) {
    const { report, unclear } = briefOf({ of });
    lines.push("", `== ${of} ==`);
    // For comparison: the personas do not get to know the headlines.
    for (const { id, publisher, title } of storyOf({ of }).articles) {
      lines.push(`${id} ${publisher}: ${title}`);
    }
    lines.push(...report.map((claim) => `- ${describeClaim(claim)}`));
    if (unclear) lines.push(`? ${unclear}`);
    lines.push(...samples.flatMap((sample) => describePost(sample, config)));
  }
  for (const { id, isCorrect, passed, codes, explanation, statements } of checker) {
    if (isCorrect === passed) continue;
    lines.push("", `[${id}] ${passed ? "wrong, but passed" : "correct, but stopped"}`);
    if (codes.length > 0) lines.push(`  codes: ${listOf(codes)}`);
    if (explanation) lines.push(`  checker: ${explanation}`);
    lines.push(...describeStatements(statements));
  }
  return lines.join("\n");
}

function figuresOf(summary: PostSummary): string[] {
  const { threads, replies, later, checker, tokens } = summary;
  const problems = Object.entries(summary.firstProblems)
    .sort(([, a], [, b]) => b - a)
    .map(([code, times]) => `${code} ${times}`);
  return [
    `threads: ${threads.total}, free checks passed first time: ${threads.firstPass}, not published: ${listOf(threads.missing)}`,
    `replies: ${replies.total}, free checks passed first time: ${replies.firstPass}, not published: ${listOf(replies.missing)}`,
    `what stopped the first drafts: ${listOf(problems)}`,
    `replies with later news: ${later.total}, without it: ${listOf(later.silent)}`,
    `another script or dialect than the persona's: ${listOf(summary.wrongVoice)}`,
    describeChecker("post", checker),
    `threads, writer: ${describeTokens(tokens.threads)}`,
    `replies, writer: ${describeTokens(tokens.replies)}`,
    `checker: ${describeTokens(tokens.checker)}`,
  ];
}

withBench(0.2, async (bench) => {
  const results = await runAll(bench);
  const summary = summarizePosts(results);
  const file = saveReport("posts", bench, { summary, ...results });
  console.log(readable(results, bench.config));
  printSummary(
    "Posts about news evaluation",
    bench,
    figuresOf(summary),
    evaluatePostBar(summary),
    "a person still has to read the posts above, and see whether each author argues for its side",
  );
  console.log(`\nFull report: ${file}`);
}).catch((error: unknown) => {
  console.error(describeFailure(error));
  process.exitCode = 1;
});
