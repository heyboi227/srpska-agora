import type { AgoraConfig } from "@/lib/config/schema";
import type { Voice } from "@/lib/context/persona";
import { BudgetRefusedError } from "@/lib/costs/gateway";
import { NOTE_LIMITS } from "@/lib/news/notes";
import { checkPost, type NewsThread } from "@/lib/news/post-checks";
import {
  ProviderCallError,
  ProviderNotConfiguredError,
  type DraftProblem,
  type EvidencedClaim,
  type FactItem,
  type GateKind,
  type StructuredValidationProvider,
  type ValidationVerdict,
} from "@/lib/providers/types";
import {
  assessSerbian,
  isAcceptableLanguage,
  type LanguageAssessment,
} from "@/lib/serbian/detect";
import { wordsInOtherDialect } from "@/lib/serbian/dialect";
import { wordsInOtherScript } from "@/lib/serbian/other-script";
import { findEncodingIssues } from "@/lib/serbian/script";
import { findTopicalMarkers, type TopicalCheck } from "@/lib/serbian/topics";

/**
 * The central publication gate. Every create and update of public prose runs
 * through runPublicationGate before any database mutation; the domain services
 * are the only callers, and nothing publishes on a non-pass outcome.
 *
 * Order matters for cost: shape, encoding, script, language, and topical
 * checks are free and run first. The structured validator (a paid call in
 * live mode) runs only when everything cheap has passed.
 */

export type GateOutcome = "pass" | "quarantine";

export interface GateInput {
  kind: GateKind;
  title?: string;
  body: string;
  /** Extra public prose validated for language and encoding only (e.g. a revision reason). */
  notes?: string[];
  /** How the author writes. Without it either script will do, and so will either dialect. */
  voice?: Voice;
  context: {
    communitySlug: string;
    communityName: string;
    inheritsTopic: boolean;
    threadTitle?: string;
    parentExcerpt?: string;
  };
  evidence?: FactItem[];
  claimedEvidenceIds?: string[];
  /** Passages of the body that name evidence for themselves: a post's citations, a note's sentences. */
  claims?: EvidencedClaim[];
  /** Notes only: the sentence of the body about what the evidence leaves open. */
  leftOpen?: string | null;
  /** Set for posts about a news story, whose facts are then all in `evidence`. */
  news?: NewsThread;
  /** Revisions only: sentences that stay although the report no longer has what they rest on. */
  outdated?: readonly string[];
  /** New threads only: existing threads on the same topic, found by the caller. */
  similarThreads?: { id: string; title: string }[];
  /** New threads only: this one is about party politics, which has had its share. */
  exceedsPartyPolitics?: boolean;
  /** Stable key so validator calls are reproducible and retries identical. */
  seed: string;
}

export interface GateReport {
  outcome: GateOutcome;
  codes: string[];
  problems: DraftProblem[];
  /** Script the text will be stored under; null when it could not be determined. */
  script: "Latin" | "Cyrillic" | null;
  language: LanguageAssessment;
  topical: TopicalCheck;
  validator: ValidationVerdict | null;
  limits: { maxTitle: number | null; maxBody: number };
}

export interface GateDependencies {
  config: AgoraConfig;
  validator: StructuredValidationProvider;
  /** The moment of the check; by it the validator tells what is past from what is current. */
  now: Date;
  /**
   * What to do when the validator fails transiently (busy gateway, retryable
   * provider error, timeout). "quarantine" (the default) records a
   * validator_unavailable decision; "throw" rethrows so a queued job can retry.
   */
  transientValidatorErrors?: "quarantine" | "throw";
}

/** A failure that is likely to pass on a later attempt rather than a verdict about the draft. */
export function isTransientValidatorError(error: unknown): boolean {
  if (error instanceof BudgetRefusedError) return error.reason === "busy";
  if (error instanceof ProviderCallError) return error.retryable;
  if (error instanceof Error) {
    return (
      error.name === "AbortError" ||
      error.name === "TimeoutError" ||
      /timed out/i.test(error.message)
    );
  }
  return false;
}

const TITLE_KINDS = new Set<GateKind>(["thread", "revision_thread"]);
const POST_KINDS = new Set<GateKind>([
  "thread",
  "comment",
  "revision_thread",
  "revision_comment",
]);
const TOPICAL_KINDS = new Set<GateKind>(["thread", "revision_thread", "summary"]);
/**
 * For the list of statements that the checker of a post about news writes first. It comes
 * on top of the configured limit, which is enough for a verdict alone.
 */
const STATEMENTS_MAX_TOKENS = 400;
/** What speaks for one persona. Everything else is the forum's own voice, which has no side. */
const PERSONA_KINDS = new Set<GateKind>([...POST_KINDS, "persona_profile"]);

function bodyLimit(kind: GateKind, config: AgoraConfig): number {
  switch (kind) {
    case "thread":
    case "revision_thread":
    case "summary":
      return config.content.maxThreadCharacters;
    case "comment":
    case "revision_comment":
      return config.content.maxCommentCharacters;
    case "persona_profile":
    case "community_description":
      return 2000;
    case "moderation_note":
      return 1000;
    case "story_note":
      return NOTE_LIMITS.points * (NOTE_LIMITS.pointChars + 1) + NOTE_LIMITS.unclearChars;
  }
}

export interface FreeChecks {
  codes: string[];
  /** What blocks publication, with the words at fault where a check can name them. */
  problems: DraftProblem[];
  script: "Latin" | "Cyrillic" | null;
  language: LanguageAssessment;
  topical: TopicalCheck;
  limits: { maxTitle: number | null; maxBody: number };
}

/** What a post says against what it cites; for a summary, which cites as a whole, less of it. */
function checkFacts(input: GateInput): DraftProblem[] {
  const { kind, title, body, claims = [], outdated, evidence = [], news } = input;
  if (POST_KINDS.has(kind)) {
    return checkPost(
      { title: TITLE_KINDS.has(kind) ? title : undefined, body, claims, outdated },
      evidence,
      news,
    );
  }
  if (kind !== "summary" || !news) return [];
  const isCited = (input.claimedEvidenceIds ?? []).length > 0;
  return checkPost({ body, claims: [] }, evidence, news).filter(
    ({ code }) => !(isCited && code === "person_without_source"),
  );
}

/** Steps 1 to 8: every check that costs nothing and needs no provider. */
export function runFreeChecks(input: GateInput, config: AgoraConfig): FreeChecks {
  const codes: string[] = [];
  const title = input.title?.trim() ?? "";
  const body = input.body.trim();
  const notes = (input.notes ?? [])
    .map((note) => note.trim())
    .filter((note) => note.length > 0);
  const needsTitle = TITLE_KINDS.has(input.kind);
  const maxBody = bodyLimit(input.kind, config);
  const maxTitle = needsTitle ? config.content.maxTitleCharacters : null;

  // 1. Shape and length.
  if (body.length === 0) codes.push("empty_body");
  if (body.length > maxBody) codes.push("body_too_long");
  if (needsTitle) {
    if (title.length === 0) codes.push("empty_title");
    else if (title.length < 8) codes.push("title_too_short");
    if (maxTitle !== null && title.length > maxTitle) codes.push("title_too_long");
  } else if (title.length > 0) {
    codes.push("unexpected_title");
  }

  // 2. Encoding.
  const allText = [title, body, ...notes].join("\n");
  for (const issue of findEncodingIssues(allText)) codes.push(issue);

  // 3. Script and language.
  const language = assessSerbian(`${title}\n${body}`);
  let script: "Latin" | "Cyrillic" | null = null;
  if (language.script.dominant === "Latin" || language.script.dominant === "Cyrillic") {
    script = language.script.dominant;
    if (!config.product.acceptedContentScripts.includes(script))
      codes.push("script_not_accepted");
  } else if (language.script.dominant === "Mixed") {
    codes.push("mixed_script");
  } else if (body.length > 0) {
    codes.push("no_letters");
  }
  if (!isAcceptableLanguage(language.outcome)) codes.push(`language_${language.outcome}`);
  for (const code of language.codes) {
    if (!codes.includes(code)) codes.push(code);
  }
  // An administrator may call something "spam" in a Cyrillic explanation.
  const strayWords =
    input.kind === "moderation_note"
      ? []
      : [...new Set(wordsInOtherScript(`${title}\n${body}`))];
  if (strayWords.length > 0) codes.push("other_script_words");
  // An author keeps to its own script and dialect, whatever it answers or writes about.
  const { voice } = input;
  if (voice && script && script !== voice.script) codes.push("wrong_script");
  const foreignWords = voice?.dialect
    ? [...new Set(wordsInOtherDialect(`${title}\n${body}`, voice.dialect))]
    : [];
  if (foreignWords.length > 0) codes.push("wrong_dialect");
  for (const note of notes) {
    const noteAssessment = assessSerbian(note);
    if (!isAcceptableLanguage(noteAssessment.outcome) && noteAssessment.tokens >= 3) {
      codes.push(`note_language_${noteAssessment.outcome}`);
    }
  }

  // 4. Topical connection for content that does not inherit it from a thread.
  const topical = findTopicalMarkers(`${title}\n${body}`);
  if (TOPICAL_KINDS.has(input.kind) && !input.context.inheritsTopic && !topical.hit) {
    codes.push("no_topical_marker");
  }

  // 5. Evidence references must come from the offered set.
  const offered = new Set((input.evidence ?? []).map((item) => item.id));
  const claimed = input.claimedEvidenceIds ?? [];
  if (claimed.some((id) => !offered.has(id))) codes.push("invented_citation");

  // 6. What a post says must stand in what it cites.
  const wrongFacts = checkFacts(input);
  codes.push(...new Set(wrongFacts.map(({ code }) => code)));

  // 7. A new thread must not repeat a recent one.
  if ((input.similarThreads ?? []).length > 0) codes.push("near_duplicate_thread");

  // 8. While the personas are neutral, party politics gets a third of the new threads.
  if (input.exceedsPartyPolitics) codes.push("party_politics_limit");

  const limits = { maxTitle, maxBody };
  const named: DraftProblem[] = [
    ...wrongFacts,
    { code: "other_script_words", detail: strayWords.join(", ") },
    { code: "wrong_dialect", detail: foreignWords.join(", ") },
  ];
  // Soft codes are recorded but do not block on their own.
  const problems = codes
    .filter((code) => !SOFT_CODES.has(code))
    .flatMap((code) => {
      const details = named.filter((problem) => problem.code === code);
      return details.length > 0 ? details : [{ code }];
    });
  return { codes, problems, script, language, topical, limits };
}

export async function runPublicationGate(
  input: GateInput,
  deps: GateDependencies,
): Promise<GateReport> {
  const { config } = deps;
  const free = runFreeChecks(input, config);
  const { codes, language, topical } = free;
  const report = (outcome: GateOutcome, validator: ValidationVerdict | null): GateReport => ({
    ...free,
    outcome,
    validator,
  });
  if (free.problems.length > 0) return report("quarantine", null);

  // 9. Structured validation, bounded and only after the cheap checks pass.
  let validator: ValidationVerdict | null = null;
  try {
    validator = await deps.validator.validate({
      kind: input.kind,
      // A summary is written in a persona's script and dialect, but speaks for the forum.
      author: PERSONA_KINDS.has(input.kind) ? input.voice?.author : undefined,
      title: TITLE_KINDS.has(input.kind) ? (input.title?.trim() ?? "") : undefined,
      body: input.body.trim(),
      context: input.context,
      heuristics: { language, topical },
      evidence: input.evidence ?? [],
      claimedEvidenceIds: input.claimedEvidenceIds ?? [],
      claims: input.claims,
      leftOpen: input.leftOpen,
      news: input.news && { unclear: input.news.unclear },
      takesSides: config.personas.takePoliticalSides && PERSONA_KINDS.has(input.kind),
      now: deps.now.toISOString(),
      seed: input.seed,
      maxOutputTokens:
        config.budget.validationMaxBilledOutputTokens +
        (input.news ? STATEMENTS_MAX_TOKENS : 0),
    });
  } catch (error) {
    if (deps.transientValidatorErrors === "throw" && isTransientValidatorError(error))
      throw error;
    codes.push(
      error instanceof BudgetRefusedError
        ? NO_VERDICT.budget
        : error instanceof ProviderNotConfiguredError
          ? NO_VERDICT.notConfigured
          : NO_VERDICT.unavailable,
    );
    return report("quarantine", null);
  }

  if (validator.verdict !== "pass") {
    codes.push(validator.verdict === "reject" ? "validator_rejected" : "validator_review");
    for (const reason of validator.reasons) codes.push(reason);
    return report("quarantine", validator);
  }

  return report("pass", validator);
}

/** The validator could not be asked, so the text was neither accepted nor refused. */
const NO_VERDICT = {
  budget: "validator_budget_refused",
  notConfigured: "validator_not_configured",
  unavailable: "validator_unavailable",
};

/** True when these are the codes of a draft that nobody has judged. */
export function lacksVerdict(codes: readonly string[]): boolean {
  return Object.values(NO_VERDICT).some((code) => codes.includes(code));
}

/** Recorded for transparency but not sufficient to block publication alone. */
const SOFT_CODES = new Set(["foreign_cyrillic_letters"]);

/** True for a code that is recorded but does not block publication on its own. */
export function isSoftCode(code: string): boolean {
  return SOFT_CODES.has(code);
}
