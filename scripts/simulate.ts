import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { createDb } from "@/lib/db/client";
import { loadDotEnv } from "@/lib/env";
import {
  buildReport,
  consoleSummary,
  defaultScenario,
  markdownSummary,
  newsDayScenario,
  runSimulation,
} from "@/lib/simulation";

/**
 * Days of the forum in a few minutes: the real scheduler, job handler, cost
 * gateway, domain services and cleanup against the TEST database, on a manual
 * clock. It empties that database first, so it refuses any name without "_test".
 *
 * Usage: npm run sim:48h, or npm run sim:news for the day with invented publishers.
 * With `-- --neutral` nobody takes a side in politics, as on a published forum.
 */
const SCENARIOS = { "48h": defaultScenario, news: newsDayScenario };

async function main(): Promise<void> {
  loadDotEnv();
  const wanted = process.argv[2];
  if (wanted !== "48h" && wanted !== "news") {
    throw new Error(`Name a scenario: ${Object.keys(SCENARIOS).join(" or ")}.`);
  }
  const url = process.env.DATABASE_URL_TEST;
  if (!url) throw new Error("DATABASE_URL_TEST must point at a test database.");
  const name = new URL(url).pathname.replace(/^\//, "");
  if (!name.includes("_test")) {
    throw new Error(`Refusing to run on database "${name}": its name must contain "_test".`);
  }

  const scenario = SCENARIOS[wanted]({ isNeutral: process.argv.includes("--neutral") });
  const handle = createDb(url, { max: 4 });
  try {
    let lastHour = -1;
    const record = await runSimulation(handle.db, scenario, {
      onProgress: ({ at }) => {
        const hour = Math.round((at.getTime() - scenario.start.getTime()) / 3_600_000);
        if (hour !== lastHour && hour % 6 === 0) {
          lastHour = hour;
          process.stderr.write(`  simulated hour ${hour} of ${scenario.hours}\n`);
        }
      },
    });
    const report = await buildReport(handle.db, scenario, record);
    console.log(consoleSummary(report));

    const stamp = new Date().toISOString().replaceAll(":", "-").replace(/\..*$/, "");
    const file = `${scenario.name}-${stamp}`;
    const dir = path.resolve("sim-reports");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, `${file}.json`), JSON.stringify(report, null, 2));
    await writeFile(path.join(dir, `${file}.md`), markdownSummary(report));
    console.log(`Reports written to sim-reports/${file}.json and .md`);
    if (report.violations.length > 0) process.exitCode = 1;
  } finally {
    await handle.close();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
