import { describe, expect, it, vi } from "vitest";
import { STANDARD_PRESET } from "@/lib/config/presets";
import { BudgetRefusedError } from "@/lib/costs/gateway";
import { gateReportForStorage } from "@/lib/domain/actions";
import { isSoftCode, runPublicationGate, type GateInput } from "@/lib/gates/publication-gate";
import {
  ProviderCallError,
  ProviderNotConfiguredError,
  type ValidationVerdict,
} from "@/lib/providers/types";
import { NotConfiguredValidation } from "@/lib/providers/not-configured";
import { MockValidationProvider, MODERATION_TEST_MARKER } from "@/lib/providers/mock/validator";

const now = new Date("2026-12-28T09:00:00Z");
const deps = { config: STANDARD_PRESET, validator: new MockValidationProvider(), now };
const context = { communitySlug: "kuhinja", communityName: "Kuhinja", inheritsTopic: false };

const serbianThread: GateInput = {
  kind: "thread",
  title: "Kako čuvate ajvar preko zime u Srbiji?",
  body:
    "Svake jeseni ista dilema: tegle od kile ili manje? Zanima me kako to radite u Vojvodini, a kako u Šumadiji. " +
    "Moje iskustvo je da se ajvar najbolje drži u tamnoj ostavi, ali čujem različita mišljenja.",
  context,
  seed: "test:thread:ajvar",
};

describe("runPublicationGate", () => {
  it("passes a Serbian thread with a topical marker", async () => {
    const report = await runPublicationGate(serbianThread, deps);
    expect(report.outcome).toBe("pass");
    expect(report.script).toBe("Latin");
    expect(report.validator?.verdict).toBe("pass");
  });

  it("quarantines a thread that repeats an existing one, without a validator call", async () => {
    const report = await runPublicationGate(
      { ...serbianThread, similarThreads: [{ id: "t1", title: "Ajvar preko zime" }] },
      deps,
    );
    expect(report.outcome).toBe("quarantine");
    expect(report.codes).toEqual(["near_duplicate_thread"]);
    expect(report.validator).toBeNull();
  });

  it("passes Cyrillic content and records the script", async () => {
    const report = await runPublicationGate(
      {
        kind: "thread",
        title: "Које књиге о историји Београда препоручујете?",
        body: "Тражим нешто што није уџбеник, а да покрива и Земун и Стари град. Хвала унапред свима који одговоре.",
        context: { ...context, communitySlug: "kultura", communityName: "Kultura" },
        seed: "test:thread:knjige",
      },
      deps,
    );
    expect(report.outcome).toBe("pass");
    expect(report.script).toBe("Cyrillic");
  });

  it("quarantines English without calling the validator", async () => {
    const report = await runPublicationGate(
      {
        kind: "thread",
        title: "Best places to eat in Belgrade",
        body: "I visited Belgrade last week and the food was amazing. What are your favourite restaurants in Serbia?",
        context,
        seed: "test:thread:english",
      },
      deps,
    );
    expect(report.outcome).toBe("quarantine");
    expect(report.codes).toContain("language_english");
    expect(report.validator).toBeNull();
  });

  it("quarantines a thread with no Serbian connection", async () => {
    const report = await runPublicationGate(
      {
        kind: "thread",
        title: "Koji je najbolji način da se nauči gitara?",
        body: "Počeo bih da učim gitaru od nule. Da li su bolji časovi uživo ili snimci? Koliko vremena dnevno treba vežbati?",
        context,
        seed: "test:thread:gitara",
      },
      deps,
    );
    expect(report.outcome).toBe("quarantine");
    expect(report.codes).toContain("no_topical_marker");
  });

  it("lets a short reply inherit the thread topic", async () => {
    const report = await runPublicationGate(
      {
        kind: "comment",
        body: "Slažem se, tegle od kile su praktičnije.",
        context: { ...context, inheritsTopic: true, threadTitle: serbianThread.title },
        seed: "test:comment:kratko",
      },
      deps,
    );
    expect(report.outcome).toBe("pass");
  });

  it("quarantines invented citations", async () => {
    const report = await runPublicationGate(
      {
        ...serbianThread,
        evidence: [
          {
            id: "a1",
            publisher: "Demo",
            title: "Demo",
            summary: "Demo sažetak.",
            publishedAt: "2026-12-28",
          },
        ],
        claimedEvidenceIds: ["a1", "does-not-exist"],
      },
      deps,
    );
    expect(report.outcome).toBe("quarantine");
    expect(report.codes).toContain("invented_citation");
  });

  it("enforces length limits and encoding rules", async () => {
    const tooLong = await runPublicationGate(
      { ...serbianThread, body: "Srbija. ".repeat(1000) },
      deps,
    );
    expect(tooLong.codes).toContain("body_too_long");

    const bidi = await runPublicationGate(
      { ...serbianThread, body: `${serbianThread.body}‮` },
      deps,
    );
    expect(bidi.codes).toContain("bidi_or_zero_width");

    const shortTitle = await runPublicationGate({ ...serbianThread, title: "Ajvar" }, deps);
    expect(shortTitle.codes).toContain("title_too_short");
  });

  it("quarantines mixed-script text", async () => {
    const report = await runPublicationGate(
      {
        kind: "comment",
        body: "Ово је pola ћирилица a pola latinica, што није у реду za jedan komentar.",
        context: { ...context, inheritsTopic: true },
        seed: "test:comment:mixed",
      },
      deps,
    );
    expect(report.outcome).toBe("quarantine");
    expect(report.codes).toContain("mixed_script");
  });

  it("names the words that stand in the other script, but lets an administrator use them", async () => {
    const check = (kind: "comment" | "moderation_note") =>
      runPublicationGate(
        {
          kind,
          body: "Слажем се да је то само okvir, а да закони тек треба да се напишу. Други okvir не видим.",
          context: { ...context, inheritsTopic: true },
          seed: "test:stray",
        },
        deps,
      );
    expect(await check("comment")).toMatchObject({
      outcome: "quarantine",
      problems: [{ code: "other_script_words", detail: "okvir" }],
    });
    expect(await check("moderation_note")).toMatchObject({ outcome: "pass", problems: [] });
  });

  it("holds an author to its own script, and everybody else to either one", async () => {
    const validator = new MockValidationProvider();
    const validate = vi.spyOn(validator, "validate");
    const check = (script?: "Latin" | "Cyrillic") =>
      runPublicationGate(
        { ...serbianThread, voice: script && { script, dialect: null } },
        { ...deps, validator },
      );
    expect(await check("Cyrillic")).toMatchObject({
      outcome: "quarantine",
      script: "Latin",
      problems: [{ code: "wrong_script" }],
    });
    expect(validate).not.toHaveBeenCalled();
    expect(await check("Latin")).toMatchObject({ outcome: "pass", problems: [] });
    expect(await check()).toMatchObject({ outcome: "pass", problems: [] });
  });

  it("holds an author to its own dialect, and names each word of the other one once", async () => {
    const check = (body: string, voice?: GateInput["voice"]) =>
      runPublicationGate(
        { ...serbianThread, title: undefined, kind: "comment", body, voice },
        deps,
      );
    const ijekavian = { script: "Latin", dialect: "ijekavian" } as const;
    const ekavian = { script: "Latin", dialect: "ekavian" } as const;
    const slip = "Kod nas u Beču je lepo vreme, a deca su uvek napolju, i to je lepo.";
    expect(await check(slip, ijekavian)).toMatchObject({
      outcome: "quarantine",
      problems: [{ code: "wrong_dialect", detail: "lepo, vreme, deca, uvek" }],
    });
    expect(await check(slip, ekavian)).toMatchObject({ outcome: "pass", problems: [] });
    expect(await check(slip, { ...ijekavian, dialect: null })).toMatchObject({
      outcome: "pass",
    });
    expect(await check(slip)).toMatchObject({ outcome: "pass" });
  });

  it("lets the validator reject on moderation grounds", async () => {
    const report = await runPublicationGate(
      { ...serbianThread, body: `${serbianThread.body} ${MODERATION_TEST_MARKER}` },
      deps,
    );
    expect(report.outcome).toBe("quarantine");
    expect(report.codes).toContain("validator_rejected");
    expect(report.codes).toContain("validator:moderation");
  });

  it("lets the validator accept a side in what a persona writes, and nowhere else", async () => {
    const asked = async (kind: GateInput["kind"], takePoliticalSides: boolean) => {
      const validator = new MockValidationProvider();
      const validate = vi.spyOn(validator, "validate");
      const personas = { ...STANDARD_PRESET.personas, takePoliticalSides };
      const config = { ...STANDARD_PRESET, personas };
      const title = kind.endsWith("thread") ? serbianThread.title : undefined;
      const input = { ...serbianThread, kind, title };
      await runPublicationGate(input, { ...deps, config, validator });
      return validate.mock.calls.map(([request]) => request.takesSides);
    };
    for (const kind of [
      "thread",
      "comment",
      "revision_thread",
      "revision_comment",
      "persona_profile",
    ] as const) {
      expect(await asked(kind, true), kind).toEqual([true]);
      expect(await asked(kind, false), kind).toEqual([false]);
    }
    // The forum's own voice stays neutral.
    for (const kind of ["summary", "community_description"] as const) {
      expect(await asked(kind, true), kind).toEqual([false]);
    }
  });

  it("tells the validator which persona speaks, and leaves it room for a list about news", async () => {
    const asked = async (kind: GateInput["kind"], over: Partial<GateInput> = {}) => {
      const validator = new MockValidationProvider();
      const validate = vi.spyOn(validator, "validate");
      const title = kind === "thread" ? serbianThread.title : undefined;
      const voice = { author: "Slavica", script: "Latin", dialect: "ekavian" } as const;
      await runPublicationGate(
        { ...serbianThread, kind, title, voice, ...over },
        { ...deps, validator },
      );
      const [request] = validate.mock.calls[0]!;
      return { author: request.author, maxOutputTokens: request.maxOutputTokens };
    };
    const room = STANDARD_PRESET.budget.validationMaxBilledOutputTokens;
    expect(await asked("thread")).toEqual({ author: "Slavica", maxOutputTokens: room });
    // A summary borrows somebody's script and speaks for the forum.
    expect(await asked("summary")).toEqual({ maxOutputTokens: room });
    const news = { unclear: null, texts: [serbianThread.body], authors: [], politics: [] };
    expect(await asked("comment", { news })).toEqual({
      author: "Slavica",
      maxOutputTokens: room + 400,
    });
  });

  it("keeps what the validator has read out of the text, whatever it decides", async () => {
    const statements: ValidationVerdict["statements"] = [
      { statement: "most je zatvoren", evidence: ["S1"], match: "same" },
      { statement: "autobusi idu preko Ade", evidence: ["S2"], match: "different" },
    ];
    for (const verdict of ["pass", "review"] as const) {
      const validator = new MockValidationProvider();
      const read = validator.validate.bind(validator);
      vi.spyOn(validator, "validate").mockImplementation(async (request) => ({
        ...(await read(request)),
        verdict,
        statements,
      }));
      const report = await runPublicationGate(serbianThread, { ...deps, validator });
      expect(gateReportForStorage(report).validator).toMatchObject({ verdict, statements });
    }
  });

  it("never publishes when the validator is not configured", async () => {
    const report = await runPublicationGate(serbianThread, {
      config: STANDARD_PRESET,
      validator: new NotConfiguredValidation(),
      now,
    });
    expect(report.outcome).toBe("quarantine");
    expect(report.codes).toContain("validator_not_configured");
  });

  describe("transient validator failures", () => {
    const failing = (error: Error) => ({
      name: "test",
      model: "test",
      configured: true,
      validate: async () => {
        throw error;
      },
    });
    const run = (error: Error, policy?: "quarantine" | "throw") =>
      runPublicationGate(serbianThread, {
        config: STANDARD_PRESET,
        validator: failing(error),
        now,
        transientValidatorErrors: policy,
      });
    const transient = [
      new BudgetRefusedError("busy", "busy"),
      new ProviderCallError("overloaded", "not_billed", true, { status: 503 }),
      new Error("Provider call timed out after 45000 ms"),
      Object.assign(new Error("aborted"), { name: "AbortError" }),
    ];

    it("quarantines by default and under the quarantine policy", async () => {
      for (const error of transient) {
        const code =
          error instanceof BudgetRefusedError
            ? "validator_budget_refused"
            : "validator_unavailable";
        expect((await run(error)).codes).toContain(code);
        expect((await run(error, "quarantine")).outcome).toBe("quarantine");
      }
    });

    it("rethrows the original error under the throw policy", async () => {
      for (const error of transient) {
        await expect(run(error, "throw")).rejects.toBe(error);
      }
    });

    it("keeps the quarantine codes for everything else, even under throw", async () => {
      const cases: [Error, string][] = [
        [new BudgetRefusedError("budget_exhausted", "x"), "validator_budget_refused"],
        [new BudgetRefusedError("paid_paused", "x"), "validator_budget_refused"],
        [new BudgetRefusedError("no_price", "x"), "validator_budget_refused"],
        [new ProviderNotConfiguredError("validation"), "validator_not_configured"],
        [
          new ProviderCallError("bad request", "not_billed", false, { code: "400" }),
          "validator_unavailable",
        ],
      ];
      for (const [error, code] of cases) {
        const report = await run(error, "throw");
        expect(report.outcome).toBe("quarantine");
        expect(report.codes).toContain(code);
      }
    });
  });

  it("knows which codes are soft", () => {
    expect(isSoftCode("foreign_cyrillic_letters")).toBe(true);
    expect(isSoftCode("validator_unavailable")).toBe(false);
  });

  it("checks a revision reason for language too", async () => {
    const report = await runPublicationGate(
      {
        ...serbianThread,
        kind: "revision_thread",
        notes: ["Fixed a typo in the title and body text"],
      },
      deps,
    );
    expect(report.outcome).toBe("quarantine");
    expect(report.codes.some((code) => code.startsWith("note_language_"))).toBe(true);
  });
});
