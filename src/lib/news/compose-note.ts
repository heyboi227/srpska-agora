import type { AgoraConfig } from "@/lib/config/schema";
import type { Voice } from "@/lib/context/persona";
import {
  runFreeChecks,
  runPublicationGate,
  type GateDependencies,
  type GateInput,
  type GateReport,
} from "@/lib/gates/publication-gate";
import type {
  DraftProblem,
  NewsSource,
  StoryNoteProvider,
  StoryNoteRequest,
} from "@/lib/providers/types";
import { checkNote } from "./note-checks";
import { HEADLINE_ONLY, headlineReasons, tidyDraft, type StoryNoteDraft } from "./notes";

/**
 * From the publishers' texts to a judged note: one paid draft, at most one paid
 * repair, then the publication gate. The service stores what comes of it, and
 * `npm run eval:notes` measures the very same steps.
 */

/** A story as the writer gets it. */
export interface NoteBrief {
  sources: readonly NewsSource[];
  communities: StoryNoteRequest["communities"];
  independentSources: number;
  /** The action key: a retry sends the same requests. */
  seed: string;
}

export interface JudgedNote {
  draft: StoryNoteDraft;
  outcome: "published" | "headline_only" | "rejected";
  codes: string[];
  /** What code alone found wrong. */
  problems: DraftProblem[];
  /** null when code alone settled the outcome. */
  report: GateReport | null;
}

export interface ComposeDeps extends GateDependencies {
  writer: StoryNoteProvider;
  /** A draft that an earlier attempt already paid for. */
  earlierDraft?: StoryNoteDraft | null;
  /** Asked before a repair is paid for; without it one is allowed. */
  mayRepair?: () => Promise<boolean>;
  /** Told of every draft that was paid for, before anything judges it. */
  onDraft?: (draft: StoryNoteDraft) => Promise<void>;
}

export async function composeNote(brief: NoteBrief, deps: ComposeDeps): Promise<JudgedNote> {
  const { config } = deps;
  const write = async (repair?: StoryNoteRequest["repair"]): Promise<StoryNoteDraft> => {
    const written = await deps.writer.writeNote({
      sources: [...brief.sources],
      communities: brief.communities,
      now: deps.now.toISOString(),
      seed: brief.seed,
      maxOutputTokens: config.budget.generationMaxBilledOutputTokens,
      repair,
    });
    const draft = tidyDraft({
      // A warning from the first draft holds for the second one too.
      sensitivity: [...(repair?.previous.sensitivity ?? []), ...written.sensitivity],
      points: written.points,
      unclear: written.unclear,
      community: written.community,
      isPartyPolitical: written.isPartyPolitical,
    });
    await deps.onDraft?.(draft);
    return draft;
  };

  let draft = deps.earlierDraft ?? (await write());
  const problems = findNoteProblems(draft, brief, config);
  if (
    problems.length > 0 &&
    config.runtime.maxPaidContentRepairs >= 1 &&
    (!deps.mayRepair || (await deps.mayRepair()))
  ) {
    try {
      draft = await write({ previous: draft, problems });
    } catch {
      // The repair is a courtesy: the first draft stays, and its problems stop it.
    }
  }
  return judgeNote(draft, brief, deps);
}

/** Decides about a draft. Only one that code finds nothing wrong with costs a paid check. */
export async function judgeNote(
  draft: StoryNoteDraft,
  brief: NoteBrief,
  deps: GateDependencies,
): Promise<JudgedNote> {
  if (isHeadlineOnly(draft, brief)) {
    const labels = draft.sensitivity.map((reason) => `sensitive:${reason}`);
    const codes = [HEADLINE_ONLY, ...labels];
    return { draft, outcome: "headline_only", codes, problems: [], report: null };
  }
  const problems = findNoteProblems(draft, brief, deps.config);
  if (problems.length > 0) {
    const codes = [...new Set(problems.map(({ code }) => code))];
    return { draft, outcome: "rejected", codes, problems, report: null };
  }
  const report = await runPublicationGate(gateInput(draft, brief), deps);
  const outcome = report.outcome === "pass" ? "published" : "rejected";
  return { draft, outcome, codes: report.codes, problems, report };
}

/** Everything code alone finds wrong; nothing when the story stays a headline anyway. */
export function findNoteProblems(
  draft: StoryNoteDraft,
  brief: NoteBrief,
  config: AgoraConfig,
): DraftProblem[] {
  if (isHeadlineOnly(draft, brief)) return [];
  return [
    ...checkNote(draft, new Map(brief.sources.map((source) => [source.id, source]))),
    ...runFreeChecks(gateInput(draft, brief), config).problems,
  ];
}

/** The note as plain text, one line per passage. */
export const noteBody = ({ points, unclear }: Pick<StoryNoteDraft, "points" | "unclear">) =>
  [...points.map(({ text }) => text), ...(unclear ? [unclear] : [])].join("\n");

const isHeadlineOnly = (draft: StoryNoteDraft, { independentSources }: NoteBrief) =>
  headlineReasons(draft.sensitivity, independentSources).length > 0;

/** The pages around the notes are in Latin script and Ekavian too. */
const FORUM_VOICE: Voice = { script: "Latin", dialect: "ekavian" };

function gateInput(draft: StoryNoteDraft, { sources, seed }: NoteBrief): GateInput {
  return {
    kind: "story_note",
    body: noteBody(draft),
    voice: FORUM_VOICE,
    context: { communitySlug: "vesti", communityName: "Vesti", inheritsTopic: true },
    evidence: sources.map(({ id, publisher, title, excerpt, publishedAt }) => ({
      id,
      publisher,
      title,
      summary: excerpt,
      publishedAt,
    })),
    claimedEvidenceIds: draft.points.flatMap(({ sourceIds }) => sourceIds),
    claims: draft.points.map(({ text, sourceIds }) => ({ text, evidenceIds: sourceIds })),
    leftOpen: draft.unclear,
    seed,
  };
}
