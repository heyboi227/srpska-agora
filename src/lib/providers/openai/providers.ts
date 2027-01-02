import {
  ProviderCallError,
  type GenerationRequest,
  type GenerationResult,
  type StoryNoteProvider,
  type StoryNoteRequest,
  type StoryNoteResult,
  type StructuredValidationProvider,
  type TextGenerationProvider,
  type Usage,
  type ValidationRequest,
  type ValidationVerdict,
} from "../types";
import type { OpenAIResponsesClient } from "./client";
import { buildStoryNotePrompt } from "./note-prompt";
import { tidyOutput } from "./output";
import { buildGenerationPrompt, buildValidationPrompt } from "./prompts";
import {
  generationJsonSchema,
  generationOutputSchema,
  storyNoteJsonSchema,
  storyNoteOutputSchema,
  validationJsonSchema,
  validationOutputSchema,
  type ValidationOutput,
} from "./schemas";

export type ReasoningEffort = "none" | "low" | "medium" | "high" | "xhigh" | "max";

export interface OpenAIProviderOptions {
  client: OpenAIResponsesClient;
  model: string;
  effort: ReasoningEffort;
}

function requestBody(
  opts: OpenAIProviderOptions,
  prompt: { instructions: string; input: string },
  maxOutputTokens: number,
  name: string,
  schema: object,
): object {
  // No temperature: reasoning models may reject it and the docs do not list it for Luna.
  return {
    model: opts.model,
    instructions: prompt.instructions,
    input: prompt.input,
    max_output_tokens: maxOutputTokens,
    reasoning: { effort: opts.effort },
    store: false,
    text: { format: { type: "json_schema", name, schema, strict: true } },
  };
}

function parseJson<T>(
  text: string,
  parse: (value: unknown) => { success: true; data: T } | { success: false },
  usage: Usage,
): T {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw malformed("not valid JSON", usage);
  }
  const result = parse(value);
  if (!result.success) throw malformed("did not match the schema", usage);
  return result.data;
}

function malformed(why: string, usage: Usage): ProviderCallError {
  return new ProviderCallError(`The model output ${why}.`, "billed", false, {
    code: "malformed_output",
    usage,
  });
}

export class OpenAIGenerationProvider implements TextGenerationProvider {
  readonly name = "openai";
  readonly configured = true;
  readonly model: string;

  constructor(private readonly opts: OpenAIProviderOptions) {
    this.model = opts.model;
  }

  async generate(request: GenerationRequest, signal?: AbortSignal): Promise<GenerationResult> {
    const body = requestBody(
      this.opts,
      buildGenerationPrompt(request),
      request.maxOutputTokens,
      "agora_generation",
      generationJsonSchema(request.purpose),
    );
    const { text, usage } = await this.opts.client.create(body, signal);
    const out = parseJson(text, (v) => generationOutputSchema.safeParse(v), usage);

    const title = tidyOutput(out.title ?? "");
    const memoryNote = tidyOutput(out.memoryNote ?? "")
      .slice(0, 200)
      .trim();
    return {
      ...(request.purpose === "thread" && title ? { title } : {}),
      body: tidyOutput(out.body),
      script: out.script,
      citations: out.citations.map(({ source, sentence }) => ({
        source: source.trim(),
        sentence: tidyOutput(sentence),
      })),
      ...(memoryNote ? { memoryNote } : {}),
      usage,
      provider: "openai",
      model: this.model,
    };
  }
}

export class OpenAIStoryNoteProvider implements StoryNoteProvider {
  readonly name = "openai";
  readonly configured = true;
  readonly model: string;

  constructor(private readonly opts: OpenAIProviderOptions) {
    this.model = opts.model;
  }

  async writeNote(request: StoryNoteRequest, signal?: AbortSignal): Promise<StoryNoteResult> {
    const slugs = request.communities.map(({ slug }) => slug);
    const body = requestBody(
      this.opts,
      buildStoryNotePrompt(request),
      request.maxOutputTokens,
      "agora_story_note",
      storyNoteJsonSchema(slugs),
    );
    const { text, usage } = await this.opts.client.create(body, signal);
    const out = parseJson(text, (v) => storyNoteOutputSchema.safeParse(v), usage);
    return {
      sensitivity: out.sensitivity,
      points: out.points.map(({ text: sentence, sources }) => ({
        text: tidyOutput(sentence),
        sourceIds: sources,
      })),
      unclear: out.unclear && tidyOutput(out.unclear),
      community: slugs.includes(out.community) ? out.community : null,
      isPartyPolitical: out.partyPolitics,
      usage,
      provider: "openai",
      model: this.model,
    };
  }
}

export class OpenAIValidationProvider implements StructuredValidationProvider {
  readonly name = "openai";
  readonly configured = true;
  readonly model: string;

  constructor(private readonly opts: OpenAIProviderOptions) {
    this.model = opts.model;
  }

  async validate(request: ValidationRequest, signal?: AbortSignal): Promise<ValidationVerdict> {
    const body = requestBody(
      this.opts,
      buildValidationPrompt(request),
      request.maxOutputTokens,
      "agora_validation",
      validationJsonSchema({ isAboutNews: request.news !== undefined }),
    );
    const { text, usage } = await this.opts.client.create(body, signal);
    const out = parseJson(text, (v) => validationOutputSchema.safeParse(v), usage);
    return {
      ...holdToItsList(out),
      languageOk: out.languageOk,
      topicalOk: out.topicalOk,
      moderationOk: out.moderationOk,
      usage,
      provider: "openai",
      model: this.model,
    };
  }
}

/** A checker that has just listed a mismatch cannot let the post pass: a person decides then. */
function holdToItsList({
  verdict,
  evidenceOk,
  reasons,
  explanation,
  statements,
}: ValidationOutput): Pick<
  ValidationVerdict,
  "verdict" | "evidenceOk" | "reasons" | "explanation" | "statements"
> {
  const wrong = statements?.filter(({ match }) => match !== "same") ?? [];
  const own = { verdict, evidenceOk, reasons, explanation: explanation.trim(), statements };
  if (verdict !== "pass" || wrong.length === 0) return own;
  const quoted = wrong.map(({ statement }) => `„${statement.trim()}“`).join(", ");
  return {
    ...own,
    verdict: "review",
    evidenceOk: false,
    reasons: [...new Set([...reasons, "validator:evidence"])],
    explanation: `Provera je propustila tekst, a sama navodi da se sa beleškom ne slaže: ${quoted}.`,
  };
}
