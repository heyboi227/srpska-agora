import { describe, expect, it } from "vitest";
import { STANDARD_PRESET } from "@/lib/config/presets";
import type { AgoraConfig } from "@/lib/config/schema";
import { configRevisions } from "@/lib/db/schema";
import { findLivePeriod } from "@/lib/eval/trial";
import { testDb } from "./helpers";

/** What a trial in live mode holds is tested on the simulated news day; this is about when it was. */

const at = (time: string) => new Date(`2027-01-11T${time}:00Z`);
const now = at("20:00");

type Mode = AgoraConfig["runtime"]["mode"];

async function periodAfter(...changes: [Mode, string][]) {
  await testDb()
    .insert(configRevisions)
    .values(
      changes.map(([mode, time], index) => ({
        revision: index + 1,
        config: { ...STANDARD_PRESET, runtime: { ...STANDARD_PRESET.runtime, mode } },
        changeKind: "admin" as const,
        createdAt: at(time),
      })),
    );
  return findLivePeriod(testDb(), now);
}

describe("the last time in live mode", () => {
  it("runs until now while live mode is on, whatever else was changed", async () => {
    expect(await periodAfter(["mock", "06:00"], ["live", "08:00"], ["live", "11:00"])).toEqual({
      from: at("08:00"),
      to: now,
      isRunning: true,
    });
  });

  it("ends when live mode is switched off, and an earlier one is left out", async () => {
    const period = await periodAfter(
      ["live", "05:00"],
      ["mock", "06:00"],
      ["live", "08:00"],
      ["live", "11:00"],
      ["mock", "15:00"],
      ["mock", "16:00"],
    );
    expect(period).toEqual({ from: at("08:00"), to: at("15:00"), isRunning: false });
  });

  it("is null when there was none", async () => {
    expect(await periodAfter(["mock", "06:00"])).toBeNull();
  });
});
