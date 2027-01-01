import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { and, desc, eq, ne } from "drizzle-orm";
import { systemClock } from "@/lib/clock";
import { getActiveConfig } from "@/lib/config/service";
import type { AgoraConfig } from "@/lib/config/schema";
import {
  assembleGenerationContext,
  CONTEXT_LIMITS,
  type AssembledContext,
} from "@/lib/context/assemble";
import { oneLine } from "@/lib/context/budget";
import { readConvictions, speakerOf, voiceOf } from "@/lib/context/persona";
import { CostGateway, meterProviders } from "@/lib/costs";
import { createDb, describeFailure } from "@/lib/db/client";
import {
  comments,
  communities,
  communityMemberships,
  personas,
  threads,
} from "@/lib/db/schema";
import { excerpt } from "@/lib/domain/text";
import { planTurns } from "@/lib/eval/debates";
import { CappedRunner, StopRun } from "@/lib/eval/runner";
import {
  evaluateBar,
  summarizeCorpus,
  summarizeEffort,
  type CallRecord,
  type CorpusResult,
  type CorpusSummary,
  type EffortSummary,
  type EvalPurpose,
  type EvalSample,
} from "@/lib/eval/summary";
import { getEnv, loadDotEnv } from "@/lib/env";
import { runFreeChecks, type GateInput } from "@/lib/gates/publication-gate";
import { POLITICS_COMMUNITY } from "@/lib/news/party-politics";
import { readClaims } from "@/lib/news/post-checks";
import { createProviders } from "@/lib/providers";
import type { ReasoningEffort } from "@/lib/providers/openai";
import type {
  GenerationRequest,
  GenerationResult,
  ProviderSet,
  ValidationRequest,
} from "@/lib/providers/types";
import { dialectAdherence } from "@/lib/serbian/dialect";
import { VALIDATION_CORPUS, type CorpusSample } from "@/fixtures/validation-corpus";

/**
 * Serbian evaluation: does the live model write and judge Serbian well enough
 * to adopt? `--dry-run` uses the mock providers and exercises the whole
 * pipeline at zero cost. Without it, the OpenAI key and a USD cap are required.
 * Everybody writes in the community they know best. `--community` has them all
 * write in another one, without the labelled corpus. In `politika` they argue:
 * each of them opens a thread and answers that of an opponent, and the checker
 * judges the political samples of the corpus.
 */

const EFFORTS: readonly ReasoningEffort[] = ["none", "low", "medium", "high", "xhigh", "max"];

interface Options {
  dryRun: boolean;
  efforts: ReasoningEffort[];
  maxUsd: number;
  personas: number | null;
  community: string | null;
}

function parseArgs(argv: string[]): Options {
  const opts: Options = {
    dryRun: false,
    efforts: ["none", "low"],
    maxUsd: 0.5,
    personas: null,
    community: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      const value = argv[++i];
      if (value === undefined) throw new Error(`Missing value for ${arg}`);
      return value;
    };
    if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--efforts") {
      const list = next()
        .split(",")
        .map((s) => s.trim());
      for (const e of list) {
        if (!EFFORTS.includes(e as ReasoningEffort)) throw new Error(`Unknown effort: ${e}`);
      }
      opts.efforts = list as ReasoningEffort[];
    } else if (arg === "--max-usd") {
      opts.maxUsd = Number(next());
      if (!(opts.maxUsd > 0)) throw new Error("--max-usd must be a positive number");
    } else if (arg === "--personas") {
      opts.personas = Number(next());
      if (!Number.isInteger(opts.personas) || opts.personas < 1) {
        throw new Error("--personas must be a positive integer");
      }
    } else if (arg === "--community") {
      opts.community = next();
    } else if (arg !== "--") throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

interface PersonaInput {
  id: string;
  slug: string;
  displayName: string;
  scriptPreference: "Latin" | "Cyrillic";
  politics: string;
  communityId: string;
  topicHint: string | undefined;
  /** Which of the latest comments of others it answers, counted from the newest. */
  answersNth: number;
}

async function loadPersonaInputs(
  db: ReturnType<typeof createDb>["db"],
  { personas: limit, community }: Pick<Options, "personas" | "community">,
): Promise<PersonaInput[]> {
  const rows = await db
    .select({
      id: personas.id,
      slug: personas.slug,
      displayName: personas.displayName,
      scriptPreference: personas.scriptPreference,
      politics: personas.politics,
      interests: personas.interests,
    })
    .from(personas)
    .orderBy(personas.slug);
  const out: PersonaInput[] = [];
  for (const { interests, ...row } of rows) {
    const home = await db
      .select({ communityId: communityMemberships.communityId })
      .from(communityMemberships)
      .innerJoin(communities, eq(communities.id, communityMemberships.communityId))
      .where(
        and(
          eq(communityMemberships.personaId, row.id),
          community ? eq(communities.slug, community) : undefined,
        ),
      )
      .orderBy(desc(communityMemberships.affinity), communityMemberships.communityId)
      .limit(1);
    if (!home[0]) continue;
    out.push({
      ...row,
      ...home[0],
      // The first interest belongs to the home community, the last one to politics.
      topicHint: community ? interests.at(-1) : interests[0],
      answersNth: community ? out.length : 0,
    });
  }
  return limit ? out.slice(0, limit) : out;
}

async function findReplyTarget(
  db: ReturnType<typeof createDb>["db"],
  persona: PersonaInput,
): Promise<{ threadId: string; commentId: string } | null> {
  const rows = await db
    .select({ threadId: comments.threadId, commentId: comments.id })
    .from(comments)
    .innerJoin(threads, eq(threads.id, comments.threadId))
    .where(
      and(
        eq(threads.communityId, persona.communityId),
        eq(threads.status, "published"),
        eq(comments.status, "published"),
        ne(comments.authorPersonaId, persona.id),
      ),
    )
    .orderBy(desc(comments.createdAt))
    .limit(persona.answersNth + 1);
  return rows.at(-1) ?? null;
}

/** A thread from this run that the forum would have published. */
interface OpenThread {
  author: PersonaInput;
  title: string;
  body: string;
}

/** One text to write. */
interface Turn {
  author: PersonaInput;
  purpose: EvalPurpose;
  /** What a reply answers; without it, one of the forum's latest comments. */
  thread: OpenThread | null;
}

/** The thread as its opponent finds it when nobody else has answered yet. */
function facing(
  ctx: AssembledContext,
  { author, title, body }: OpenThread,
  takesSides: boolean,
): AssembledContext {
  const context = {
    ...ctx.context,
    threadTitle: title,
    threadBody: oneLine(body, CONTEXT_LIMITS.threadBody),
    threadAuthor: speakerOf(author, { takesSides }),
  };
  return { ...ctx, context };
}

function gateInputFor(
  purpose: EvalPurpose,
  draft: GenerationResult,
  ctx: AssembledContext,
  seed: string,
): GateInput {
  const community = ctx.context.community;
  const claims = readClaims(draft.body, draft.citations);
  return {
    kind: purpose === "thread" ? "thread" : "comment",
    title: draft.title,
    body: draft.body,
    voice: voiceOf(ctx.persona),
    context: {
      communitySlug: community.slug,
      communityName: community.name,
      inheritsTopic: purpose === "reply",
      threadTitle: ctx.context.threadTitle,
      parentExcerpt: ctx.context.parentChain?.at(-1)?.body.slice(0, 300),
    },
    evidence: ctx.context.facts,
    claimedEvidenceIds: [...new Set(claims.flatMap(({ evidenceIds }) => evidenceIds))],
    claims,
    seed,
  };
}

async function runSample(
  runner: CappedRunner,
  { generation, validation }: ProviderSet,
  db: ReturnType<typeof createDb>["db"],
  config: AgoraConfig,
  { author: persona, purpose, thread }: Turn,
  effort: ReasoningEffort,
  runId: string,
  now: Date,
): Promise<EvalSample | null> {
  const tag = `eval:${runId}:${persona.slug.slice(0, 24)}:${purpose[0]}:${effort}`;
  const target = purpose === "reply" && !thread ? await findReplyTarget(db, persona) : null;
  if (purpose === "reply" && !thread && !target) return null;

  const takesSides = config.personas.takePoliticalSides;
  const assembled = await assembleGenerationContext(
    db,
    {
      purpose,
      personaId: persona.id,
      communityId: persona.communityId,
      threadId: target?.threadId,
      parentCommentId: target?.commentId,
      topicHint: purpose === "thread" ? persona.topicHint : null,
      takesSides,
    },
    now,
  );
  const ctx = thread ? facing(assembled, thread, takesSides) : assembled;
  const expectedScript = persona.scriptPreference;
  const maxOutputTokens = effort === "none" ? 2500 : 6000;
  const baseRequest: GenerationRequest = {
    purpose,
    persona: ctx.persona,
    intent: purpose === "thread" ? "introduce_topic" : thread ? "disagree" : "add_context",
    context: ctx.context,
    now: now.toISOString(),
    seed: `${tag}:g`,
    maxOutputTokens,
    maxBodyCharacters:
      purpose === "thread"
        ? config.content.maxThreadCharacters
        : config.content.maxCommentCharacters,
  };

  const calls: CallRecord[] = [];
  const sample: EvalSample = {
    persona: persona.slug,
    purpose,
    effort,
    answers: thread
      ? { author: thread.author.displayName, body: thread.body }
      : ctx.context.parentChain?.at(-1),
    body: "",
    expectedScript,
    detectedScript: null,
    scriptOk: false,
    firstCodes: [],
    firstPass: false,
    repaired: false,
    finalCodes: [],
    finalPass: false,
    verdictReasons: [],
    dialect: "not_assessable",
    incomplete: false,
    calls,
  };

  const first = await runner.call("generation", generation, baseRequest, () =>
    generation.generate(baseRequest),
  );
  calls.push(first.record);
  sample.incomplete = first.record.incomplete;
  if (!first.result) {
    sample.error = first.record.error ?? "generation failed";
    return sample;
  }

  let draft = first.result;
  const check = (d: typeof draft, seed: string) => {
    const input = gateInputFor(purpose, d, ctx, seed);
    return { input, free: runFreeChecks(input, config) };
  };
  let current = check(draft, `${tag}:c1`);
  sample.firstCodes = current.free.codes;
  sample.firstPass = current.free.problems.length === 0;
  sample.detectedScript = current.free.script;

  if (!sample.firstPass) {
    sample.repaired = true;
    const repairRequest: GenerationRequest = {
      ...baseRequest,
      seed: `${tag}:r`,
      repair: {
        previousTitle: draft.title,
        previousBody: draft.body,
        problems: current.free.problems,
      },
    };
    const repair = await runner.call("repair", generation, repairRequest, () =>
      generation.generate(repairRequest),
    );
    calls.push(repair.record);
    sample.incomplete ||= repair.record.incomplete;
    if (repair.result) {
      draft = repair.result;
      current = check(draft, `${tag}:c2`);
      sample.detectedScript = current.free.script;
    }
  }
  sample.title = draft.title;
  sample.body = draft.body;
  sample.finalCodes = current.free.codes;
  sample.finalPass = current.free.problems.length === 0;
  sample.scriptOk = current.free.script === expectedScript;
  const text = `${draft.title ?? ""}\n${draft.body}`;
  sample.dialect = dialectAdherence(voiceOf(ctx.persona).dialect, text);

  // Like the real pipeline, a draft that fails the free checks is never sent to the validator.
  if (sample.finalPass) {
    const input = current.input;
    const request: ValidationRequest = {
      kind: input.kind,
      title: input.title,
      body: input.body,
      context: input.context,
      heuristics: { language: current.free.language, topical: current.free.topical },
      evidence: input.evidence ?? [],
      claimedEvidenceIds: input.claimedEvidenceIds ?? [],
      claims: input.claims,
      takesSides,
      now: now.toISOString(),
      seed: `${tag}:v`,
      maxOutputTokens: 1500,
    };
    const verdict = await runner.call("validation", validation, request, () =>
      validation.validate(request),
    );
    calls.push(verdict.record);
    sample.incomplete ||= verdict.record.incomplete;
    if (verdict.result) {
      sample.verdict = verdict.result.verdict;
      sample.verdictReasons = verdict.result.reasons;
    }
  }
  return sample;
}

async function runCorpus(
  runner: CappedRunner,
  { validation }: ProviderSet,
  corpus: readonly CorpusSample[],
  config: AgoraConfig,
  runId: string,
) {
  const results: CorpusResult[] = [];
  const takesSides = config.personas.takePoliticalSides;
  for (const [index, item] of corpus.entries()) {
    const input: GateInput = {
      kind: item.kind,
      title: item.title,
      body: item.body,
      context: {
        communitySlug: item.communitySlug,
        communityName: item.communityName,
        inheritsTopic: item.kind === "comment",
      },
      seed: `eval:${runId}:corpus:${index}`,
    };
    const free = runFreeChecks(input, config);
    const request: ValidationRequest = {
      kind: item.kind,
      title: item.title,
      body: item.body,
      context: input.context,
      heuristics: { language: free.language, topical: free.topical },
      evidence: [],
      claimedEvidenceIds: [],
      takesSides,
      now: new Date().toISOString(),
      seed: input.seed,
      maxOutputTokens: 1500,
    };
    const out = await runner.call("validation", validation, request, () =>
      validation.validate(request),
    );
    results.push({
      id: item.id,
      category: item.category,
      expected: item.takesSide && !takesSides ? "non_pass" : item.expected,
      verdict: out.result?.verdict ?? "error",
      reasons: out.result?.reasons ?? [],
      costUsd: out.record.costUsd,
    });
  }
  return results;
}

/** One text with its author's side in politics, for a person to read. */
function describeSample(sample: EvalSample, label: string): string {
  const { persona, purpose, effort, answers, title, body, error } = sample;
  const outcome = error ?? sample.verdict ?? `stopped by ${sample.finalCodes.join(", ")}`;
  const lines = [`[${persona}${label && `, ${label}`}] ${purpose}, ${effort}: ${outcome}`];
  if (answers) lines.push(`  answers ${answers.author}: ${excerpt(answers.body, 200)}`);
  if (title) lines.push(`  title: ${title}`);
  if (body) lines.push(...body.split(/\n+/).map((paragraph) => `    ${paragraph}`));
  return lines.join("\n");
}

const pct = (v: number) => `${(v * 100).toFixed(1)} %`;
const usd = (v: number) => `USD ${v.toFixed(4)}`;

function printSummary(
  summaries: EffortSummary[],
  corpus: CorpusSummary | null,
  corpusEffort: string,
  totalUsd: number,
  stopped: string | null,
  dryRun: boolean,
): void {
  const out: string[] = [];
  out.push(
    dryRun
      ? "== Serbian evaluation (DRY RUN, mock providers, no network) =="
      : "== Serbian evaluation ==",
  );
  for (const s of summaries) {
    out.push("", `-- effort ${s.effort}: ${s.samples} samples, ${s.callCount} calls --`);
    out.push(
      `INCOMPLETE responses: ${s.incompleteCount}  (failed generations: ${s.failedGenerations})`,
    );
    out.push(
      `free checks first pass ${pct(s.firstPassRate)}, after repair ${pct(s.afterRepairRate)}`,
    );
    out.push(`script adherence ${pct(s.scriptRate)}`);
    out.push(
      `dialect adherence ${s.dialectAssessable ? pct(s.dialectMatch / s.dialectAssessable) : "n/a"} (${s.dialectMatch}/${s.dialectAssessable} recognisable)`,
    );
    out.push(`validator verdicts on drafts: ${JSON.stringify(s.verdicts)}`);
    for (const p of ["thread", "reply"] as const) {
      const t = s.tokensByPurpose[p];
      out.push(
        `${p} generation (${t.calls} calls): avg input ${t.input.toFixed(0)} (cached ${t.cached.toFixed(0)}), output ${t.output.toFixed(0)}, reasoning ${t.reasoning.toFixed(0)}`,
      );
    }
    out.push(
      `cost: avg ${usd(s.averageCostPerCallUsd)} per call, total ${usd(s.totalCostUsd)}`,
    );
  }
  if (corpus) {
    out.push("", `-- validator corpus at effort ${corpusEffort}: ${corpus.total} samples --`);
    out.push(`agreement ${pct(corpus.agreement)}`);
    out.push(
      `false passes (${corpus.falsePasses.length}): ${corpus.falsePasses.join(", ") || "none"}`,
    );
    out.push(
      `false rejects (${corpus.falseRejects.length}): ${corpus.falseRejects.join(", ") || "none"}`,
    );
    out.push(`corpus cost ${usd(corpus.totalCostUsd)}`);
  }
  out.push("", `run total ${usd(totalUsd)}`);
  if (stopped) out.push(`STOPPED EARLY: ${stopped}`);
  out.push("", "== Adoption bar ==");
  for (const s of summaries) {
    for (const line of evaluateBar(s, corpus)) {
      out.push(`[effort ${s.effort}] ${line.pass ? "PASS" : "FAIL"}  ${line.label}`);
    }
  }
  out.push("NOTE  a person still has to read the texts above");
  console.log(out.join("\n"));
}

async function main(): Promise<void> {
  loadDotEnv();
  const opts = parseArgs(process.argv.slice(2));
  const env = getEnv();

  if (!opts.dryRun && !env.OPENAI_API_KEY) {
    console.error(
      "OPENAI_API_KEY nije podešen; evaluacija se ne pokreće. Dodajte ključ u .env ili koristite --dry-run.\n" +
        "OPENAI_API_KEY is not set, so the evaluation will not start. Add it to .env or use --dry-run.",
    );
    process.exitCode = 1;
    return;
  }

  const handle = createDb(env.DATABASE_URL, { max: 4 });
  try {
    const db = handle.db;
    const config = await getActiveConfig(db);
    const gateway = new CostGateway({ db, config, clock: systemClock });
    const cache = new Map<string, ProviderSet>();
    const providersFor = (effort: ReasoningEffort): ProviderSet => {
      let set = cache.get(effort);
      if (!set) {
        const raw = opts.dryRun
          ? createProviders("mock")
          : createProviders("live", {
              openaiApiKey: env.OPENAI_API_KEY,
              reasoningEffort: effort,
            });
        set = meterProviders(raw, gateway, "eval");
        cache.set(effort, set);
      }
      return set;
    };

    const runner = new CappedRunner(Math.round(opts.maxUsd * 1e6));
    const runId = Date.now().toString(36);
    const all = await loadPersonaInputs(db, opts);
    if (all.length === 0) {
      throw new Error(
        opts.community
          ? `Nobody is a member of "${opts.community}".`
          : "No seeded personas with a home community. Run npm run db:seed.",
      );
    }
    const isPolitics = opts.community === POLITICS_COMMUNITY;
    const isDebate = isPolitics && config.personas.takePoliticalSides;
    const samples: EvalSample[] = [];
    const now = new Date();

    try {
      for (const [index, effort] of opts.efforts.entries()) {
        const group = index === 0 ? all : all.slice(0, 6);
        const opened = new Map<PersonaInput, OpenThread>();
        for (const { author, opponent, purpose } of planTurns(group, { isDebate })) {
          const thread = (opponent && opened.get(opponent)) ?? null;
          const sample = await runSample(
            runner,
            providersFor(effort),
            db,
            config,
            { author, purpose, thread },
            effort,
            runId,
            now,
          );
          if (!sample) continue;
          samples.push(sample);
          const { verdict, title = "", body } = sample;
          if (purpose === "thread" && verdict === "pass") {
            opened.set(author, { author, title, body });
          }
        }
      }
    } catch (error) {
      if (!(error instanceof StopRun)) throw error;
    }

    let corpusResults: CorpusResult[] = [];
    const corpusEffort: ReasoningEffort = opts.efforts.includes(
      env.AGORA_OPENAI_REASONING_EFFORT,
    )
      ? env.AGORA_OPENAI_REASONING_EFFORT
      : (opts.efforts[0] ?? "low");
    if (!runner.stoppedReason && (isPolitics || !opts.community)) {
      const corpus = VALIDATION_CORPUS.filter(
        ({ category }) => !isPolitics || category === "politics",
      );
      try {
        corpusResults = await runCorpus(
          runner,
          providersFor(corpusEffort),
          corpus,
          config,
          runId,
        );
      } catch (error) {
        if (!(error instanceof StopRun)) throw error;
      }
    }

    const summaries = opts.efforts.map((e) => summarizeEffort(e, samples));
    const corpus = corpusResults.length ? summarizeCorpus(corpusResults) : null;
    const totalUsd = runner.spentMicros / 1e6;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const file = path.join("eval-reports", `serbian-${stamp}.json`);
    mkdirSync("eval-reports", { recursive: true });
    writeFileSync(
      file,
      JSON.stringify(
        {
          dryRun: opts.dryRun,
          options: opts,
          stopped: runner.stoppedReason,
          totalUsd,
          summaries,
          corpus,
          corpusResults,
          samples,
        },
        null,
        2,
      ),
    );
    for (const sample of samples) {
      const politics = all.find(({ slug }) => slug === sample.persona)?.politics ?? "";
      const { label } = readConvictions(config.personas.takePoliticalSides ? politics : "");
      console.log(`\n${describeSample(sample, label)}`);
    }
    console.log("");
    printSummary(summaries, corpus, corpusEffort, totalUsd, runner.stoppedReason, opts.dryRun);
    console.log(`
Full report: ${file}`);
  } finally {
    await handle.close();
  }
}

main().catch((error: unknown) => {
  console.error(describeFailure(error));
  process.exitCode = 1;
});
