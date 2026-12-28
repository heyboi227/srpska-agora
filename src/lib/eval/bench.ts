import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { systemClock } from "@/lib/clock";
import type { AgoraConfig } from "@/lib/config/schema";
import { getActiveConfig } from "@/lib/config/service";
import { CostGateway, meterProviders } from "@/lib/costs";
import { createDb, type Db } from "@/lib/db/client";
import { getEnv, loadDotEnv } from "@/lib/env";
import { createProviders } from "@/lib/providers";
import type { ProviderSet } from "@/lib/providers/types";
import type { CheckerSummary } from "./news-summary";
import { CappedRunner } from "./runner";
import type { BarLine, TokenAverages } from "./summary";

/** What the news evaluations run on, from the command line to the printed bar. */

/**
 * `--dry-run` uses the mock providers at zero cost. Otherwise the OpenAI key is
 * required, and `--max-usd` caps the spending below the limits of the forum.
 */
export interface Bench {
  config: AgoraConfig;
  /** Metered: every call is on the forum's own bill. */
  providers: ProviderSet;
  runner: CappedRunner;
  /** Part of every seed, so that another run asks anew. */
  runId: string;
  maxUsd: number;
  isDryRun: boolean;
  effort: string;
}

export async function withBench(
  defaultMaxUsd: number,
  run: (bench: Bench, db: Db) => Promise<void>,
): Promise<void> {
  loadDotEnv();
  const { values } = parseArgs({
    options: {
      "dry-run": { type: "boolean", default: false },
      "max-usd": { type: "string", default: String(defaultMaxUsd) },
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
    const effort = env.AGORA_OPENAI_REASONING_EFFORT;
    const providers = isDryRun
      ? createProviders("mock")
      : createProviders("live", { openaiApiKey: env.OPENAI_API_KEY, reasoningEffort: effort });
    const gateway = new CostGateway({ db: handle.db, config, clock: systemClock });
    await run(
      {
        config,
        providers: meterProviders(providers, gateway, "eval"),
        runner: new CappedRunner(Math.round(maxUsd * 1e6)),
        runId: Date.now().toString(36),
        maxUsd,
        isDryRun,
        effort,
      },
      handle.db,
    );
  } finally {
    await handle.close();
  }
}

/** Prints one line per finished sample, with what has been spent so far. */
export function progressLog({ runner }: Bench, total: number) {
  let done = 0;
  return (id: string, outcome: string) => {
    done += 1;
    const spent = (runner.spentMicros / 1e6).toFixed(4);
    console.log(`${String(done).padStart(3)}/${total}  USD ${spent}  ${id}: ${outcome}`);
  };
}

/** Writes everything down for later; the directory stays out of the repository. */
export function saveReport(
  name: string,
  { isDryRun, effort, maxUsd, runner }: Bench,
  results: object,
): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const file = path.join("eval-reports", `${name}-${stamp}.json`);
  mkdirSync("eval-reports", { recursive: true });
  const totalUsd = runner.spentMicros / 1e6;
  const run = { isDryRun, effort, maxUsd, totalUsd, stopped: runner.stoppedReason };
  writeFileSync(file, JSON.stringify({ ...run, ...results }, null, 2));
  return file;
}

export const listOf = (ids: readonly string[]) => ids.join(", ") || "none";

export const describeTokens = ({ calls, input, cached, output, reasoning }: TokenAverages) =>
  `${calls} calls, avg input ${input.toFixed(0)} (cached ${cached.toFixed(0)}), output ${output.toFixed(0)} (reasoning ${reasoning.toFixed(0)})`;

export const describeChecker = (
  noun: string,
  { stopped, passed, unanswered }: CheckerSummary,
) =>
  `checker: correct ${noun}s stopped: ${listOf(stopped)}; wrong ${noun}s passed: ${listOf(passed)}; without an answer: ${listOf(unanswered)}`;

/** The end of every report: the figures, what was spent, and the bar. */
export function printSummary(
  title: string,
  { isDryRun, effort, runner: { spentMicros, stoppedReason } }: Bench,
  figures: readonly string[],
  bar: readonly BarLine[],
  note: string,
): void {
  const out = [
    "",
    isDryRun
      ? `== ${title} (DRY RUN: mock providers, the bar says nothing about a model) ==`
      : `== ${title}, reasoning effort ${effort} ==`,
    ...figures,
    `run total USD ${(spentMicros / 1e6).toFixed(4)}`,
  ];
  if (stoppedReason) out.push(`STOPPED EARLY: ${stoppedReason}`);
  out.push("", "== Bar ==");
  for (const { label, pass } of bar) out.push(`${pass ? "PASS" : "FAIL"}  ${label}`);
  if (stoppedReason) out.push("FAIL  every sample was evaluated");
  out.push(`NOTE  ${note}`);
  console.log(out.join("\n"));
}
