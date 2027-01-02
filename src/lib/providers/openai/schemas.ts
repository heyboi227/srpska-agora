import { z } from "zod";
import { NOTE_LIMITS } from "@/lib/news/notes";
import { SENSITIVITIES } from "@/lib/news/sensitivity";
import { STATEMENT_MATCHES, type GenerationPurpose } from "../types";

/**
 * Strict JSON schemas sent to the model (every property required, no extras,
 * optional values nullable) and the zod mirrors that parse what comes back.
 */

export const VALIDATOR_REASONS = [
  "validator:language",
  "validator:off_topic",
  "validator:evidence",
  "validator:moderation",
  "validator:impersonation",
  "validator:hostility",
  "validator:privacy",
  "validator:low_value",
  "validator:sensitive",
] as const;

/** The community a note names when nothing ties the event to Serbia. */
export const NO_COMMUNITY = "none";

/**
 * The model writes the properties in this order, so it settles on a script before it
 * writes a word. Only a thread has a title, and it must have one: allowed to say null,
 * the model often does.
 */
export function generationJsonSchema(purpose: GenerationPurpose) {
  return {
    type: "object",
    properties: {
      script: { type: "string", enum: ["Latin", "Cyrillic"] },
      title: { type: purpose === "thread" ? "string" : ["string", "null"] },
      body: { type: "string" },
      citations: {
        type: "array",
        items: {
          type: "object",
          properties: { source: { type: "string" }, sentence: { type: "string" } },
          required: ["source", "sentence"],
          additionalProperties: false,
        },
      },
      memoryNote: { type: ["string", "null"] },
    },
    required: ["script", "title", "body", "citations", "memoryNote"],
    additionalProperties: false,
  } as const;
}

const VERDICT_PROPERTIES = {
  verdict: { type: "string", enum: ["pass", "reject", "review"] },
  languageOk: { type: "boolean" },
  topicalOk: { type: "boolean" },
  evidenceOk: { type: "boolean" },
  moderationOk: { type: "boolean" },
  reasons: { type: "array", items: { type: "string", enum: [...VALIDATOR_REASONS] } },
  explanation: { type: "string" },
} as const;

/** In this order again: with the verdict first, the model would decide before it has compared. */
const STATEMENTS = {
  type: "array",
  items: {
    type: "object",
    properties: {
      statement: { type: "string" },
      evidence: { type: "array", items: { type: "string" } },
      match: { type: "string", enum: [...STATEMENT_MATCHES] },
    },
    required: ["statement", "evidence", "match"],
    additionalProperties: false,
  },
} as const;

/** The checker of a post about news first lists what the post says about the event. */
export function validationJsonSchema({ isAboutNews }: { isAboutNews: boolean }) {
  const properties = {
    ...(isAboutNews ? { statements: STATEMENTS } : {}),
    ...VERDICT_PROPERTIES,
  };
  return {
    type: "object",
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  } as const;
}

/** The same for every story, however many sources it has: the provider prepares each new schema anew. */
export function storyNoteJsonSchema(communities: readonly string[]) {
  const sources = Array.from({ length: NOTE_LIMITS.sources }, (_, index) => `S${index + 1}`);
  return {
    type: "object",
    properties: {
      sensitivity: { type: "array", items: { type: "string", enum: [...SENSITIVITIES] } },
      points: {
        type: "array",
        items: {
          type: "object",
          properties: {
            text: { type: "string" },
            sources: { type: "array", items: { type: "string", enum: sources } },
          },
          required: ["text", "sources"],
          additionalProperties: false,
        },
      },
      unclear: { type: ["string", "null"] },
      community: { type: "string", enum: [...communities, NO_COMMUNITY] },
      partyPolitics: { type: "boolean" },
    },
    required: ["sensitivity", "points", "unclear", "community", "partyPolitics"],
    additionalProperties: false,
  } as const;
}

export const generationOutputSchema = z.object({
  script: z.enum(["Latin", "Cyrillic"]),
  title: z.string().nullable(),
  body: z.string(),
  citations: z.array(z.object({ source: z.string(), sentence: z.string() })),
  memoryNote: z.string().nullable(),
});

export const validationOutputSchema = z.object({
  statements: z
    .array(
      z.object({
        statement: z.string(),
        evidence: z.array(z.string()),
        match: z.enum(STATEMENT_MATCHES),
      }),
    )
    .optional(),
  verdict: z.enum(["pass", "reject", "review"]),
  languageOk: z.boolean(),
  topicalOk: z.boolean(),
  evidenceOk: z.boolean(),
  moderationOk: z.boolean(),
  reasons: z.array(z.enum(VALIDATOR_REASONS)),
  explanation: z.string(),
});

export const storyNoteOutputSchema = z.object({
  sensitivity: z.array(z.enum(SENSITIVITIES)),
  points: z.array(z.object({ text: z.string(), sources: z.array(z.string()) })),
  unclear: z.string().nullable(),
  community: z.string(),
  partyPolitics: z.boolean(),
});

export type GenerationOutput = z.infer<typeof generationOutputSchema>;
export type ValidationOutput = z.infer<typeof validationOutputSchema>;
