import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { createDb } from "@/lib/db/client";
import { getEnv, loadDotEnv } from "@/lib/env";
import { findLivePeriod, loadTrial } from "@/lib/eval/trial";
import { trialReport } from "@/lib/eval/trial-report";
import { belgradeDayKey } from "@/lib/time";

/**
 * Sets every text about the news from the last time in live mode beside its
 * sources, for a person to judge. It only reads the database, so it can run
 * while live mode is on. The report quotes publishers and stays out of the
 * repository.
 *
 * Usage: npm run trial:report
 */
async function main(): Promise<void> {
  loadDotEnv();
  const env = getEnv();
  const { db, close } = createDb(env.DATABASE_URL, { max: 2 });
  try {
    const period = await findLivePeriod(db, new Date());
    if (!period) throw new Error("The forum has not been in live mode yet.");
    const report = trialReport(await loadTrial(db, period), env.AGORA_PUBLIC_BASE_URL);
    const file = path.join("trial-reports", `trial-${belgradeDayKey(period.from)}.md`);
    await mkdir("trial-reports", { recursive: true });
    await writeFile(file, report);
    console.log(`Report written to ${file}`);
  } finally {
    await close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
