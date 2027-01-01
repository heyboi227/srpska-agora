import { translateCitations, type FactNames } from "@/lib/context/facts";
import type { Voice } from "@/lib/context/persona";
import {
  runFreeChecks,
  runPublicationGate,
  type GateDependencies,
  type GateInput,
  type GateReport,
} from "@/lib/gates/publication-gate";
import { findClaimedSentence, readClaims, type NewsThread } from "@/lib/news/post-checks";
import type {
  DraftProblem,
  FactItem,
  GenerationRequest,
  QuotedCitation,
  TextGenerationProvider,
} from "@/lib/providers/types";

/**
 * A post on its way from the model through the publication gate, without the
 * forum around it: nothing here reads or stores anything. The services wrap
 * these steps, and `npm run eval:posts` measures the very same ones.
 */

export interface PostDraft {
  /** Threads only. A revision without one keeps the title. */
  title?: string;
  body: string;
  /** The sources are article ids. */
  citations: QuotedCitation[];
}

/** Why the free checks stopped a draft. */
export interface Refusal {
  problems: DraftProblem[];
  similarThreads: { title: string }[];
}

/**
 * Asked for a better draft when the free checks stop one, at most once and
 * before anything is paid for the final check. Null leaves the draft as it is.
 */
export type CorrectDraft = (stopped: PostDraft, why: Refusal) => Promise<PostDraft | null>;

export interface StoppedDraft {
  draft: PostDraft;
  why: Refusal;
}

/** Has a post written, or written anew after the free checks have stopped a draft. */
export async function writePost(
  generation: TextGenerationProvider,
  request: GenerationRequest,
  names: FactNames,
  stopped?: StoppedDraft,
): Promise<PostDraft & { memoryNote?: string }> {
  const { title, body, citations, memoryNote } = await generation.generate(
    stopped ? repairRequest(request, stopped) : request,
  );
  return { title, body, citations: translateCitations(citations, names), memoryNote };
}

function repairRequest(
  request: GenerationRequest,
  { draft, why }: StoppedDraft,
): GenerationRequest {
  const similar = why.similarThreads.map(({ title }) => title);
  return {
    ...request,
    // The hint led to the repeated topic; the repair is free to leave it.
    context:
      similar.length > 0 ? { ...request.context, topicHint: undefined } : request.context,
    repair: {
      previousTitle: draft.title,
      previousBody: draft.body,
      problems: why.problems,
      ...(similar.length > 0 ? { similarThreadTitles: similar } : {}),
    },
  };
}

/**
 * The earlier sources of what a revision leaves as it was and does not cite anew.
 * A writer gets its published text without them, and no sentence may lose its source that way.
 */
export function keptCitations(
  { body, citations }: PostDraft,
  earlier: readonly QuotedCitation[],
): QuotedCitation[] {
  const cited = new Set(readClaims(body, citations).map(({ text }) => text));
  return earlier.flatMap(({ source, sentence }) => {
    const kept = findClaimedSentence(body, sentence);
    return kept && !cited.has(kept) ? [{ source, sentence: kept }] : [];
  });
}

/** What the gate has to know about a post besides its words. */
export interface PostSetting {
  kind: "thread" | "comment" | "revision_thread" | "revision_comment";
  /** Public prose beside the post, such as the reason for a revision. */
  notes?: string[];
  /** The persona's. */
  voice: Voice;
  context: GateInput["context"];
  /** Set in a thread about a news story, whose facts are then the only ones. */
  news?: NewsThread;
  /** The action key: a retry asks the validator the same question. */
  seed: string;
}

export function gateInputFor(
  { title, body, citations }: PostDraft,
  setting: PostSetting,
  evidence: FactItem[],
): GateInput {
  const { kind, context } = setting;
  const claims = readClaims(body, citations);
  return {
    ...setting,
    title: title ?? (kind === "revision_thread" ? context.threadTitle : undefined),
    body,
    evidence,
    claimedEvidenceIds: [...new Set(claims.flatMap(({ evidenceIds }) => evidenceIds))],
    claims,
  };
}

export interface JudgedPost {
  /** The draft that was judged last. */
  draft: PostDraft;
  input: GateInput;
  report: GateReport;
}

/** Takes a draft through the gate; its author may correct it once. */
export async function judgePost(
  draft: PostDraft,
  prepare: (draft: PostDraft) => Promise<GateInput>,
  correct: CorrectDraft | undefined,
  deps: GateDependencies,
): Promise<JudgedPost> {
  let judged = draft;
  let input = await prepare(judged);
  const { problems } = runFreeChecks(input, deps.config);
  if (correct && problems.length > 0) {
    const similarThreads = input.similarThreads ?? [];
    const corrected = await correct(judged, { problems, similarThreads });
    if (corrected) {
      judged = corrected;
      input = await prepare(judged);
    }
  }
  return { draft: judged, input, report: await runPublicationGate(input, deps) };
}
