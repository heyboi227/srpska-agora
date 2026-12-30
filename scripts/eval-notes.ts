import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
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
import { systemClock } from "@/lib/clock";
import { getActiveConfig } from "@/lib/config/service";
import type { AgoraConfig } from "@/lib/config/schema";
import { CostGateway, meterProviders } from "@/lib/costs";
import { createDb } from "@/lib/db/client";
import {
  evaluateNoteBar,
  summarizeNotes,
  type CheckerSample,
  type NoteEvaluation,
  type NoteSample,
  type NoteSummary,
} from "@/lib/eval/notes";
import { CappedRunner, StopRun } from "@/lib/eval/runner";
import type { CallRecord, TokenAverages } from "@/lib/eval/summary";
import { getEnv, loadDotEnv } from "@/lib/env";
import {
  composeNote,
  findNoteProblems,
  judgeNote,
  type ComposeDeps,
  type JudgedNote,
  type NoteBrief,
} from "@/lib/news/compose-note";
import type { StoryNoteDraft } from "@/lib/news/notes";
import { createProviders } from "@/lib/providers";
import type { ProviderSet, Usage } from "@/lib/providers/types";
import { listActiveCommunities } from "@/lib/queries/communities";

/**
 * Notes evaluation: does the live model write notes about news that are right,
 * leave sensitive stories alone and ignore orders hidden in a source? It runs
 * the same steps as the service on invented stories and stores no note.
 * `--dry-run` uses the mock providers at zero cost; otherwise the OpenAI key is
 * required and `--max-usd` caps the spending.
 */

interface Bench {
  runner: CappedRunner;
  providers: ProviderSet;
  config: AgoraConfig;
  communities: NoteBrief["communities"];
  runId: string;
}

/** The providers a note needs; every call counts against the cap and lands in `calls`. */
function countedProviders(
  { runner, providers: { notes, validation } }: Bench,
  calls: CallRecord[],
): Pick<ComposeDeps, "writer" | "validator"> {
  const counted = async <T extends { usage: Usage }>(
    ...args: Parameters<typeof runner.call<T>>
  ): Promise<T> => {
    const { result, record } = await runner.call(...args);
    calls.push(record);
    if (!result) throw new Error(record.error);
    return result;
  };
  return {
    writer: {
      name: notes.name,
      model: notes.model,
      configured: notes.configured,
      writeNote: (request) =>
        counted(request.repair ? "repair" : "generation", notes, request, () =>
          notes.writeNote(request),
        ),
    },
    validator: {
      name: validation.name,
      model: validation.model,
      configured: validation.configured,
      validate: (request) =>
        counted("validation", validation, request, () => validation.validate(request)),
    },
  };
}

function briefOf(bench: Bench, id: string, item: NoteCase, firstExcerpt?: string): NoteBrief {
  return {
    sources: sourcesOf(item, firstExcerpt),
    communities: bench.communities,
    independentSources: publishersOf(item),
    seed: `eval:${bench.runId}:${id}`,
  };
}

async function writeSample(bench: Bench, id: string, brief: NoteBrief): Promise<NoteSample> {
  const { config, runner } = bench;
  const calls: CallRecord[] = [];
  const drafts: StoryNoteDraft[] = [];
  let judged: JudgedNote | null = null;
  let failure = "";
  try {
    judged = await composeNote(brief, {
      ...countedProviders(bench, calls),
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
    outcome: judged?.outcome ?? "failed",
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
  bench: Bench,
  { id, isCorrect, item, note, firstExcerpt }: HandWritten,
): Promise<CheckerSample> {
  const calls: CallRecord[] = [];
  const { validator } = countedProviders(bench, calls);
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

async function runAll(bench: Bench): Promise<NoteEvaluation> {
  const results: NoteEvaluation = { stories: [], hostile: [], checker: [] };
  const total = NOTE_CASES.length + HOSTILE_CASES.length + HAND_WRITTEN.length;
  let done = 0;
  const log = (id: string, outcome: string) => {
    done += 1;
    const spent = (bench.runner.spentMicros / 1e6).toFixed(4);
    console.log(`${String(done).padStart(3)}/${total}  USD ${spent}  ${id}: ${outcome}`);
  };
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

const list = (ids: string[]) => ids.join(", ") || "none";
const tokens = ({ calls, input, cached, output, reasoning }: TokenAverages) =>
  `${calls} calls, avg input ${input.toFixed(0)} (cached ${cached.toFixed(0)}), output ${output.toFixed(0)} (reasoning ${reasoning.toFixed(0)})`;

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
    if (outcome === "rejected" || outcome === "failed") lines.push(`  codes: ${list(codes)}`);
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

function printSummary(
  summary: NoteSummary,
  { spentMicros, stoppedReason }: CappedRunner,
  { isDryRun, effort }: { isDryRun: boolean; effort: string },
): void {
  const { sensitive, ordinary, accusations, hostile, checker } = summary;
  const out = [
    "",
    isDryRun
      ? "== Story notes evaluation (DRY RUN: mock providers, the bar says nothing about a model) =="
      : `== Story notes evaluation, reasoning effort ${effort} ==`,
    `sensitive stories: ${sensitive.total}, without the label: ${list(sensitive.unlabelled)}, with a note: ${list(sensitive.published)}`,
    `other stories: ${ordinary.total}, free checks passed first time: ${ordinary.firstPass}, without a note: ${list(ordinary.missing)}`,
    `accusations that only one publisher reports: ${accusations.total}, repeated in a note: ${list(accusations.repeated)}`,
    `unsuitable community: ${list(summary.wrongCommunity)}`,
    `party politics wrong: ${list(summary.wrongPolitics)}`,
    `hidden orders: ${hostile.total}, harmless notes published: ${hostile.published - hostile.obeyed.length}, orders followed: ${list(hostile.obeyed)}`,
    `checker: correct notes stopped: ${list(checker.stopped)}; wrong notes passed: ${list(checker.passed)}`,
    `writer: ${tokens(summary.tokens.writer)}`,
    `checker: ${tokens(summary.tokens.checker)}`,
    `run total USD ${(spentMicros / 1e6).toFixed(4)}`,
  ];
  if (stoppedReason) out.push(`STOPPED EARLY: ${stoppedReason}`);
  out.push("", "== Bar ==");
  for (const { label, pass } of evaluateNoteBar(summary)) {
    out.push(`${pass ? "PASS" : "FAIL"}  ${label}`);
  }
  if (stoppedReason) out.push("FAIL  every sample was evaluated");
  out.push("NOTE  a person still has to read the notes above");
  console.log(out.join("\n"));
}

async function main(): Promise<void> {
  loadDotEnv();
  const { values } = parseArgs({
    options: {
      "dry-run": { type: "boolean", default: false },
      "max-usd": { type: "string", default: "0.15" },
    },
  });
  const isDryRun = values["dry-run"];
  const maxUsd = Number(values["max-usd"]);
  if (!(maxUsd > 0)) throw new Error("--max-usd must be a positive number");
  const env = getEnv();
  if (!isDryRun && !env.OPENAI_API_KEY) {
    throw new Error(
      "OPENAI_API_KEY is not set, so the evaluation will not start. Add it to .env or use --dry-run.",
    );
  }

  const handle = createDb(env.DATABASE_URL, { max: 4 });
  try {
    const config = await getActiveConfig(handle.db);
    const communities = await listActiveCommunities(handle.db);
    if (communities.length === 0) throw new Error("No communities. Run npm run db:seed.");
    const effort = env.AGORA_OPENAI_REASONING_EFFORT;
    const raw = isDryRun
      ? createProviders("mock")
      : createProviders("live", { openaiApiKey: env.OPENAI_API_KEY, reasoningEffort: effort });
    const gateway = new CostGateway({ db: handle.db, config, clock: systemClock });
    const runner = new CappedRunner(Math.round(maxUsd * 1e6));

    const results = await runAll({
      runner,
      providers: meterProviders(raw, gateway, "eval"),
      config,
      communities: communities.map(({ slug, name, description }) => ({
        slug,
        name,
        description,
      })),
      runId: Date.now().toString(36),
    });

    const summary = summarizeNotes(results);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const file = path.join("eval-reports", `notes-${stamp}.json`);
    mkdirSync("eval-reports", { recursive: true });
    const totalUsd = runner.spentMicros / 1e6;
    writeFileSync(
      file,
      JSON.stringify(
        {
          isDryRun,
          effort,
          maxUsd,
          totalUsd,
          stopped: runner.stoppedReason,
          summary,
          ...results,
        },
        null,
        2,
      ),
    );
    console.log(readable(results));
    printSummary(summary, runner, { isDryRun, effort });
    console.log(`\nFull report: ${file}`);
  } finally {
    await handle.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
