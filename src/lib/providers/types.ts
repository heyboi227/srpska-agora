import type { StoryNoteDraft } from "@/lib/news/notes";
import type { LanguageAssessment } from "@/lib/serbian/detect";
import type { TopicalCheck } from "@/lib/serbian/topics";

/**
 * Provider interfaces. Four separate capabilities, because they are priced,
 * bounded, and mocked differently. The server never trusts a provider result:
 * generated posts and notes go through the publication gate, and validator
 * verdicts only ever narrow what may be published.
 */

export type ContentScript = "Latin" | "Cyrillic";

export type Intent =
  | "introduce_topic"
  | "ask_question"
  | "answer_question"
  | "add_context"
  | "disagree"
  | "alternative_interpretation"
  | "correct_earlier"
  | "summarize";

export const INTENTS: readonly Intent[] = [
  "introduce_topic",
  "ask_question",
  "answer_question",
  "add_context",
  "disagree",
  "alternative_interpretation",
  "correct_earlier",
  "summarize",
];

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  /** Reasoning tokens are billed as output where the provider reports them. */
  reasoningTokens: number;
  /** Input tokens served from the provider's prompt cache (a subset of inputTokens). */
  cachedInputTokens: number;
  /** Input tokens put into that cache, at a price of their own (also a subset). */
  cacheWriteTokens?: number;
  estimatedCostUsd: number;
}

export const ZERO_USAGE: Usage = {
  inputTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
  cachedInputTokens: 0,
  estimatedCostUsd: 0,
};

/** Deterministic synthetic usage for mocks: about three characters per token, no cost. */
export function syntheticUsage(request: unknown, outputText: string): Usage {
  return {
    inputTokens: Math.ceil(JSON.stringify(request).length / 3),
    outputTokens: Math.ceil(outputText.length / 3),
    reasoningTokens: 0,
    cachedInputTokens: 0,
    estimatedCostUsd: 0,
  };
}

export interface PersonaBrief {
  id: string;
  slug: string;
  displayName: string;
  style: string;
  scriptPreference: ContentScript;
  vocabularyNotes: string;
  interests: string[];
  /** The convictions it argues from. Missing when it has to stay neutral. */
  politics?: string;
}

export interface FactItem {
  /** The article's id; a model gets a short name instead ("S1"), and the server translates. */
  id: string;
  publisher: string;
  /** Missing in a discussion about news: there only what the forum's own note says counts. */
  title?: string;
  summary: string;
  /** ISO time; only the day when the publisher gives no more than that. */
  publishedAt: string;
}

/**
 * A news story as its discussion gets to know it: the forum's own checked note and
 * who reports what it says. Nobody has checked the headlines, so they are not here.
 */
export interface StoryContext {
  sources: {
    /** "S1", "S2"...: cited like a fact. */
    id: string;
    publisher: string;
    /** ISO time; only the day when the publisher gives no more than that. */
    publishedAt: string;
    /** Came or changed after the discussion began, and nobody there has told what it says. */
    isNew: boolean;
  }[];
  /** What is reported, sentence by sentence, with the sources of each. */
  report: EvidencedClaim[];
  /** What the sources leave open. */
  unclear: string | null;
}

export interface Speaker {
  author: string;
  /** Where the author stands in politics, in a few words, while the personas take sides. */
  side?: string;
}

export interface ConversationTurn extends Speaker {
  body: string;
}

export type GenerationPurpose =
  "thread" | "reply" | "revision" | "summary" | "profile" | "community_description";

export interface GenerationRequest {
  purpose: GenerationPurpose;
  persona: PersonaBrief;
  intent: Intent;
  context: {
    community: { slug: string; name: string; description: string };
    topicHint?: string;
    threadTitle?: string;
    /** The thread's opening post (published text only, truncated), for replies and summaries. */
    threadBody?: string;
    /** Who wrote it, for replies. */
    threadAuthor?: Speaker;
    threadSummary?: string;
    parentChain?: ConversationTurn[];
    recentComments?: ConversationTurn[];
    facts?: FactItem[];
    /** Set in a discussion about news, which then has no other facts. */
    story?: StoryContext;
    memory?: string[];
    /** For revisions: the current text and the reason to revise. */
    currentBody?: string;
    revisionReason?: string;
  };
  /** The moment of writing (ISO), so a model can tell old from new. */
  now: string;
  /** Stable key (the action key) so a mock is reproducible and a retry is identical. */
  seed: string;
  maxOutputTokens: number;
  /** Length limit for the body, so a live model can be told. */
  maxBodyCharacters: number;
  /** Feedback for the one paid repair attempt: the previous draft and what was wrong with it. */
  repair?: {
    previousTitle?: string;
    previousBody: string;
    problems: DraftProblem[];
    /** Titles of the existing threads a near-duplicate draft repeated. */
    similarThreadTitles?: string[];
  };
}

/** What an automatic check found: its code and, where it can tell, the words at fault. */
export interface DraftProblem {
  code: string;
  detail?: string;
}

/** A sentence of the text, word for word, and the fact it rests on. */
export interface QuotedCitation {
  /** The fact's id. */
  source: string;
  sentence: string;
}

export interface GenerationResult {
  title?: string;
  body: string;
  script: ContentScript;
  /** The gate rejects sources that were not offered and sentences that are not in the text. */
  citations: QuotedCitation[];
  /** Private note (at most 200 characters) the persona keeps as memory; never public. */
  memoryNote?: string;
  usage: Usage;
  provider: string;
  model: string;
}

/** One news item as the note writer sees it. The texts are the publisher's own. */
export interface NewsSource {
  /** "S1", "S2"...: the server knows which article it stands for. */
  id: string;
  publisher: string;
  /** Whom the publisher credits: an agency, another publisher, an author. */
  credit: string | null;
  title: string;
  /** The start of the publisher's text. */
  excerpt: string;
  /** ISO time; only the day when the publisher gives no more than that. */
  publishedAt: string;
}

export interface StoryNoteRequest {
  sources: NewsSource[];
  /** The communities the story may suit. */
  communities: { slug: string; name: string; description: string }[];
  /** The moment of writing (ISO). */
  now: string;
  /** Stable key (the action key) so a mock is reproducible and a retry is identical. */
  seed: string;
  maxOutputTokens: number;
  /** Feedback for the one paid repair attempt. */
  repair?: { previous: StoryNoteDraft; problems: DraftProblem[] };
}

export interface StoryNoteResult extends StoryNoteDraft {
  usage: Usage;
  provider: string;
  model: string;
}

export type GateKind =
  | "thread"
  | "comment"
  | "revision_thread"
  | "revision_comment"
  | "persona_profile"
  | "community_description"
  | "moderation_note"
  | "summary"
  | "story_note";

/** How what a post says compares with the evidence. Everything but "same" stops it. */
export const STATEMENT_MATCHES = ["same", "claim_as_fact", "different", "absent"] as const;

/** Something a post says about the event, as the validator has read it. */
export interface CheckedStatement {
  statement: string;
  /** The evidence that says it, or says it differently. */
  evidence: string[];
  match: (typeof STATEMENT_MATCHES)[number];
}

/** A passage of the text under review and the evidence it names for itself. */
export interface EvidencedClaim {
  text: string;
  evidenceIds: string[];
}

export interface ValidationRequest {
  kind: GateKind;
  /** The display name of the persona that speaks. Missing for the forum's own voice. */
  author?: string;
  title?: string;
  body: string;
  context: {
    communitySlug: string;
    communityName: string;
    /** Replies inherit topical relevance from their thread. */
    inheritsTopic: boolean;
    threadTitle?: string;
    parentExcerpt?: string;
  };
  heuristics: {
    language: LanguageAssessment;
    topical: TopicalCheck;
  };
  evidence: FactItem[];
  claimedEvidenceIds: string[];
  /** Which evidence stands behind which passage, where the text says so. */
  claims?: EvidencedClaim[];
  /** Notes only: their sentence about what the evidence leaves open. */
  leftOpen?: string | null;
  /** Set when a post is about a news story, which `evidence` then holds in full. */
  news?: {
    /** What the story leaves open, in the forum's own words. */
    unclear: string | null;
  };
  /** Set when the author is a persona that may take sides in politics. */
  takesSides?: boolean;
  /** The moment of the check (ISO). */
  now: string;
  seed: string;
  maxOutputTokens: number;
}

export type Verdict = "pass" | "reject" | "review";

export interface ValidationVerdict {
  verdict: Verdict;
  languageOk: boolean;
  topicalOk: boolean;
  evidenceOk: boolean;
  moderationOk: boolean;
  /** Concise decision codes, e.g. "validator:off_topic". */
  reasons: string[];
  /** Serbian, one or two sentences, suitable for the administrator queue. Can be empty for a pass. */
  explanation: string;
  /** Posts about news only: what they say about the event, compared piece by piece. */
  statements?: CheckedStatement[];
  usage: Usage;
  provider: string;
  model: string;
}

export interface SearchRequest {
  query: string;
  maxResults: number;
  seed: string;
}

export interface SearchResultItem {
  url: string;
  title: string;
  snippet: string;
  publisher?: string;
  publishedAt?: string;
}

export interface SearchResult {
  items: SearchResultItem[];
  /** Number of billable search calls this request consumed. */
  billableCalls: number;
  usage: Usage;
  provider: string;
}

// Every provider names its model up front so the cost gateway can price a call
// before dispatching it. The optional signal lets the gateway enforce a timeout.

export interface TextGenerationProvider {
  readonly name: string;
  readonly model: string;
  readonly configured: boolean;
  generate(request: GenerationRequest, signal?: AbortSignal): Promise<GenerationResult>;
}

export interface StoryNoteProvider {
  readonly name: string;
  readonly model: string;
  readonly configured: boolean;
  writeNote(request: StoryNoteRequest, signal?: AbortSignal): Promise<StoryNoteResult>;
}

export interface StructuredValidationProvider {
  readonly name: string;
  readonly model: string;
  readonly configured: boolean;
  validate(request: ValidationRequest, signal?: AbortSignal): Promise<ValidationVerdict>;
}

export interface NewsSearchProvider {
  readonly name: string;
  readonly model: string;
  readonly configured: boolean;
  search(request: SearchRequest, signal?: AbortSignal): Promise<SearchResult>;
}

export interface ProviderSet {
  mode: "mock" | "live";
  generation: TextGenerationProvider;
  notes: StoryNoteProvider;
  validation: StructuredValidationProvider;
  search: NewsSearchProvider;
}

/** Raised by a live adapter that has no credentials. Never falls back to mock output. */
export class ProviderNotConfiguredError extends Error {
  constructor(public readonly capability: keyof Omit<ProviderSet, "mode">) {
    super(`Provider for ${capability} is not configured.`);
    this.name = "ProviderNotConfiguredError";
  }
}

/**
 * How a failed provider call was billed. "not_billed": the provider refused it
 * before doing work (a 4xx, a refused connection). "billed": it did work and
 * reported usage (an incomplete or refused response). "ambiguous": the outcome
 * is unknown (a timeout, a dropped connection), so the cost gateway counts the
 * full estimate until a reconciliation settles it.
 */
export type ProviderBilling = "not_billed" | "billed" | "ambiguous";

/** Raised by adapters so the cost gateway and the job runner know what a failure cost and whether to retry. */
export class ProviderCallError extends Error {
  constructor(
    message: string,
    public readonly billing: ProviderBilling,
    public readonly retryable: boolean,
    public readonly details: { status?: number; code?: string; usage?: Usage } = {},
  ) {
    super(message);
    this.name = "ProviderCallError";
  }
}
