import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { THREAD_FIXTURES } from "@/fixtures/threads";
import { agentActions, threads } from "@/lib/db/schema";
import { findSimilarThreads, SIMILAR_THREAD_WINDOW_DAYS } from "@/lib/domain/similar-threads";
import { createThread } from "@/lib/domain/threads";
import { executeActionJob } from "@/lib/jobs/handlers";
import type { GenerationRequest, GenerationResult } from "@/lib/providers/types";
import { ZERO_USAGE } from "@/lib/providers/types";
import { jobHarness, type JobHarness } from "./jobs-fixture";
import { testDb } from "./helpers";

const db = testDb();
const DAY = 24 * 3_600_000;

const seeded = THREAD_FIXTURES.find((t) => t.key === "vaterpolo");
if (!seeded) throw new Error("the vaterpolo fixture is missing");

/** The thread the live run opened next to the seeded one; only its title is on record. */
const NEAR_DUPLICATE = {
  title: "Bazeni u Srbiji: kako vratiti publiku na vaterpolo i plivanje?",
  body: "Zanima me šta bi u vašem gradu privuklo ljude na bazen i kako to izgleda u praksi.",
};
const DIFFERENT = {
  title: "Odbojka u Srbiji: ko trenira decu u malim gradovima?",
  body: "Zanima me kako izgleda rad sa decom van Beograda i ko im je prvi pokazao ovaj sport.",
};

const draft = (text: { title: string; body: string }): GenerationResult => ({
  ...text,
  script: "Latin",
  citations: [],
  usage: ZERO_USAGE,
  provider: "mock",
  model: "mock-deterministic-v1",
});

/** Publishes the seeded water polo thread; its community does not matter to the check. */
async function withSeededThread(): Promise<{ h: JobHarness; existingId: string }> {
  const h = await jobHarness(db);
  const created = await createThread(
    {
      actor: h.people.personaA,
      actionKey: "fx:vaterpolo",
      communitySlug: h.people.communitySlug,
      title: seeded!.title,
      body: seeded!.body,
    },
    h.deps().buildContext(h.config),
  );
  if (created.status !== "published") throw new Error("fixture thread not published");
  h.val.calls = 0;
  return { h, existingId: created.id };
}

const planThread = (h: JobHarness) =>
  h.plan("thread", {
    personaId: h.people.personaBId,
    threadId: null,
    intent: "ask_question",
    topicHint: "bazeni",
  });

const threadCount = async () => (await db.select({ id: threads.id }).from(threads)).length;

describe("near-duplicate threads", () => {
  it("repairs a near-duplicate once and publishes the different topic", async () => {
    const { h } = await withSeededThread();
    h.gen.script = (request: GenerationRequest) =>
      draft(request.repair ? DIFFERENT : NEAR_DUPLICATE);
    const out = await executeActionJob(await planThread(h), h.deps());

    expect(out.outcome).toBe("published");
    const [thread] = await db
      .select({ title: threads.title })
      .from(threads)
      .where(eq(threads.id, out.resultId ?? ""));
    expect(thread?.title).toBe(DIFFERENT.title);

    expect(h.gen.requests).toHaveLength(2);
    expect(h.gen.requests[0]?.context.topicHint).toBe("bazeni");
    expect(h.gen.requests[1]?.context.topicHint).toBeUndefined();
    expect(h.gen.requests[1]?.repair).toMatchObject({
      problems: [{ code: "near_duplicate_thread" }],
      similarThreadTitles: [seeded.title],
    });
  });

  it("quarantines a repair that still repeats the topic, without paying for validation", async () => {
    const { h, existingId } = await withSeededThread();
    h.gen.script = () => draft(NEAR_DUPLICATE);
    const before = await threadCount();
    const out = await executeActionJob(await planThread(h), h.deps());

    expect(out).toMatchObject({ outcome: "quarantined", code: "near_duplicate_thread" });
    expect(h.gen.requests).toHaveLength(2);
    expect(h.val.calls).toBe(0);
    expect(await threadCount()).toBe(before);
    const [action] = await db
      .select({ gateReport: agentActions.gateReport })
      .from(agentActions)
      .where(eq(agentActions.id, out.actionId ?? ""));
    expect(action?.gateReport?.similarThreads).toEqual([
      { id: existingId, title: seeded.title },
    ]);
  });

  it("publishes a different topic without a repair", async () => {
    const { h } = await withSeededThread();
    h.gen.script = () => draft(DIFFERENT);
    const out = await executeActionJob(await planThread(h), h.deps());
    expect(out.outcome).toBe("published");
    expect(h.gen.requests).toHaveLength(1);
  });

  it("ignores hidden threads and threads that have been quiet for the whole window", async () => {
    const { h, existingId } = await withSeededThread();
    const now = h.clock.now();
    const find = (at: Date) => findSimilarThreads(db, NEAR_DUPLICATE, at);
    expect((await find(now)).map((t) => t.id)).toEqual([existingId]);
    expect(
      await find(new Date(now.getTime() + (SIMILAR_THREAD_WINDOW_DAYS + 1) * DAY)),
    ).toEqual([]);
    await db.update(threads).set({ status: "hidden" }).where(eq(threads.id, existingId));
    expect(await find(now)).toEqual([]);
  });
});
