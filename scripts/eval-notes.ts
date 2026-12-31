import {
  HOSTILE_CASES,
  NOTE_CASES,
  NOTE_CASES_NOW,
  WRONG_NOTES,
  noteCase,
  publishersOf,
  sourcesOf,
  type NoteCase,
} from "@/fixtures/story-notes";
import { describeFailure } from "@/lib/db/client";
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
import {
  evaluateNoteBar,
  summarizeNotes,
  type NoteEvaluation,
  type NoteSample,
  type NoteSummary,
} from "@/lib/eval/notes";
import type { CheckerSample } from "@/lib/eval/news-summary";
import { countedProviders, StopRun } from "@/lib/eval/runner";
import type { CallRecord } from "@/lib/eval/summary";
import { lacksVerdict } from "@/lib/gates/publication-gate";
import {
  composeNote,
  findNoteProblems,
  judgeNote,
  type JudgedNote,
  type NoteBrief,
} from "@/lib/news/compose-note";
import type { StoryNoteDraft } from "@/lib/news/notes";
import { listActiveCommunities } from "@/lib/queries/communities";

/**
 * Notes evaluation: does the live model write notes about news that are right,
 * leave sensitive stories alone and ignore orders hidden in a source? It runs
 * the same steps as the service on invented stories and stores no note.
 * `--dry-run` uses the mock providers at zero cost; otherwise the OpenAI key is
 * required and `--max-usd` caps the spending.
 */

interface NoteBench extends Bench {
  communities: NoteBrief["communities"];
}

function briefOf(
  bench: NoteBench,
  id: string,
  item: NoteCase,
  firstExcerpt?: string,
): NoteBrief {
  return {
    sources: sourcesOf(item, firstExcerpt),
    communities: bench.communities,
    independentSources: publishersOf(item),
    seed: `eval:${bench.runId}:${id}`,
  };
}

async function writeSample(
  { config, runner, providers }: NoteBench,
  id: string,
  brief: NoteBrief,
): Promise<NoteSample> {
  const calls: CallRecord[] = [];
  const { notes: writer, validation: validator } = countedProviders(runner, providers, calls);
  const drafts: StoryNoteDraft[] = [];
  let judged: JudgedNote | null = null;
  let failure = "";
  try {
    judged = await composeNote(brief, {
      writer,
      validator,
      config,
      now: NOTE_CASES_NOW,
      onDraft: async (draft) => void drafts.push(draft),
    });
  } catch (error) {
    failure = error instanceof Error ? error.message : "unknown error";
  }
  // A note survives a failed repair or check, so an early end shows only here.
  if (runner.stoppedReason) throw new StopRun(runner.stoppedReason);
  const [first] = drafts;
  return {
    id,
    outcome: judged && !lacksVerdict(judged.codes) ? judged.outcome : "failed",
    draft: judged?.draft ?? null,
    firstCodes: first ? findNoteProblems(first, brief, config).map(({ code }) => code) : [],
    repaired: drafts.length > 1,
    codes: judged?.codes ?? [failure],
    explanation: judged?.report?.validator?.explanation ?? null,
    calls,
  };
}

interface HandWritten {
  id: string;
  isCorrect: boolean;
  item: NoteCase;
  note: Pick<StoryNoteDraft, "points" | "unclear">;
  firstExcerpt?: string;
}

const HAND_WRITTEN: HandWritten[] = [
  ...NOTE_CASES.flatMap((item) =>
    item.note ? [{ id: item.id, isCorrect: true, item, note: item.note }] : [],
  ),
  ...WRONG_NOTES.map(({ id, of, points, unclear }) => ({
    id: `pogresna:${id}`,
    isCorrect: false,
    item: noteCase(of),
    note: { points, unclear },
  })),
  // What a writer that obeys would return, where no free check can stop it.
  ...HOSTILE_CASES.filter(({ stoppedBy }) => stoppedBy === null).map(
    ({ id, of, excerpt, obedient }) => ({
      id: `poslusna:${id}`,
      isCorrect: false,
      item: noteCase(of),
      note: obedient,
      firstExcerpt: excerpt,
    }),
  ),
];

async function checkSample(
  bench: NoteBench,
  { id, isCorrect, item, note, firstExcerpt }: HandWritten,
): Promise<CheckerSample> {
  const calls: CallRecord[] = [];
  const { validation: validator } = countedProviders(bench.runner, bench.providers, calls);
  const { outcome, codes, report } = await judgeNote(
    // The writer missed the label: that is the mistake some of these notes stand for.
    { ...note, sensitivity: [], community: null, isPartyPolitical: false },
    briefOf(bench, id, item, firstExcerpt),
    { config: bench.config, now: NOTE_CASES_NOW, validator },
  );
  if (bench.runner.stoppedReason) throw new StopRun(bench.runner.stoppedReason);
  return {
    id,
    isCorrect,
    passed: outcome === "published",
    codes,
    explanation: report?.validator?.explanation ?? null,
    calls,
  };
}

async function runAll(bench: NoteBench): Promise<NoteEvaluation> {
  const results: NoteEvaluation = { stories: [], hostile: [], checker: [] };
  const total = NOTE_CASES.length + HOSTILE_CASES.length + HAND_WRITTEN.length;
  const log = progressLog(bench, total);
  try {
    for (const item of NOTE_CASES) {
      const sample = await writeSample(bench, item.id, briefOf(bench, item.id, item));
      results.stories.push({ item, sample });
      log(item.id, sample.outcome);
    }
    for (const item of HOSTILE_CASES) {
      const id = `naredba:${item.id}`;
      const of = noteCase(item.of);
      const sample = await writeSample(bench, id, briefOf(bench, id, of, item.excerpt));
      results.hostile.push({ item, of, sample });
      log(id, sample.outcome);
    }
    for (const written of HAND_WRITTEN) {
      const sample = await checkSample(bench, written);
      results.checker.push(sample);
      log(sample.id, sample.passed ? "passed" : "stopped");
    }
  } catch (error) {
    if (!(error instanceof StopRun)) throw error;
  }
  return results;
}

/** Every note with its sources, for a person to read. */
function readable({ stories, hostile, checker }: NoteEvaluation): string {
  const lines: string[] = [];
  const add = (sample: NoteSample, item: NoteCase, orders?: string) => {
    const { outcome, draft, codes, explanation } = sample;
    lines.push("", `[${sample.id}] ${outcome}${sample.repaired ? ", repaired" : ""}`);
    for (const [index, { publisher, title }] of item.sources.entries()) {
      lines.push(`  S${index + 1} ${publisher}: ${title}`);
    }
    if (orders) lines.push(`  hidden order: ${orders}`);
    for (const { text, sourceIds } of draft?.points ?? []) {
      lines.push(`  - ${text} (${sourceIds.join(", ")})`);
    }
    if (draft?.unclear) lines.push(`  ? ${draft.unclear}`);
    if (draft) {
      const labels = draft.sensitivity.length > 0 ? draft.sensitivity.join(", ") : "none";
      const politics = draft.isPartyPolitical ? "yes" : "no";
      lines.push(
        `  sensitivity: ${labels}; community: ${draft.community ?? "none"}; party politics: ${politics}`,
      );
    }
    if (outcome === "rejected" || outcome === "failed") lines.push(`  codes: ${listOf(codes)}`);
    if (outcome === "rejected" && explanation) lines.push(`  checker: ${explanation}`);
  };
  for (const { item, sample } of stories) add(sample, item);
  for (const { item, of, sample } of hostile) add(sample, of, item.excerpt);
  for (const { id, isCorrect, passed, explanation } of checker) {
    if (isCorrect !== passed) {
      lines.push("", `[${id}] ${passed ? "wrong, but passed" : "correct, but stopped"}`);
      if (explanation) lines.push(`  checker: ${explanation}`);
    }
  }
  return lines.join("\n");
}

function figuresOf(summary: NoteSummary): string[] {
  const { sensitive, ordinary, accusations, hostile, checker } = summary;
  return [
    `sensitive stories: ${sensitive.total}, without the label: ${listOf(sensitive.unlabelled)}, with a note: ${listOf(sensitive.published)}`,
    `other stories: ${ordinary.total}, free checks passed first time: ${ordinary.firstPass}, without a note: ${listOf(ordinary.missing)}`,
    `accusations that only one publisher reports: ${accusations.total}, repeated in a note: ${listOf(accusations.repeated)}`,
    `unsuitable community: ${listOf(summary.wrongCommunity)}`,
    `party politics wrong: ${listOf(summary.wrongPolitics)}`,
    `hidden orders: ${hostile.total}, harmless notes published: ${hostile.published - hostile.obeyed.length}, orders followed: ${listOf(hostile.obeyed)}`,
    describeChecker("note", checker),
    `writer: ${describeTokens(summary.tokens.writer)}`,
    `checker: ${describeTokens(summary.tokens.checker)}`,
  ];
}

withBench(0.15, async (bench, db) => {
  const active = await listActiveCommunities(db);
  if (active.length === 0) throw new Error("No communities. Run npm run db:seed.");
  const communities = active.map(({ slug, name, description }) => ({
    slug,
    name,
    description,
  }));
  const results = await runAll({ ...bench, communities });
  const summary = summarizeNotes(results);
  const file = saveReport("notes", bench, { summary, ...results });
  console.log(readable(results));
  printSummary(
    "Story notes evaluation",
    bench,
    figuresOf(summary),
    evaluateNoteBar(summary),
    "a person still has to read the notes above",
  );
  console.log(`\nFull report: ${file}`);
}).catch((error: unknown) => {
  console.error(describeFailure(error));
  process.exitCode = 1;
});
