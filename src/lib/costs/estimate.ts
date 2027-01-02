import type { Usage } from "@/lib/providers/types";
import type { ModelPrice } from "./prices";

/** The instructions and the JSON schema, which the payload does not show: 800 to 3,000 tokens. */
const INSTRUCTION_TOKENS = 3500;

/** Conservative for Serbian (Cyrillic included). */
export function estimateInputTokens(payload: unknown): number {
  return Math.ceil((JSON.stringify(payload) ?? "").length / 2) + INSTRUCTION_TOKENS;
}

/**
 * A true upper bound: all of the input at its highest price, and max_output_tokens
 * caps reasoning and visible output together.
 */
export function estimateUpperBoundMicros(
  price: ModelPrice,
  estimatedInputTokens: number,
  maxOutputTokens: number,
): number {
  return Math.ceil(
    estimatedInputTokens * Math.max(price.inputPerMillionUsd, price.cacheWritePerMillionUsd) +
      maxOutputTokens * price.outputPerMillionUsd +
      (price.perCallUsd ?? 0) * 1e6,
  );
}

export function actualCostMicros(price: ModelPrice, usage: Usage): number {
  const cached = Math.min(usage.cachedInputTokens, usage.inputTokens);
  const written = Math.min(usage.cacheWriteTokens ?? 0, usage.inputTokens - cached);
  return Math.ceil(
    (usage.inputTokens - cached - written) * price.inputPerMillionUsd +
      cached * price.cachedInputPerMillionUsd +
      written * price.cacheWritePerMillionUsd +
      usage.outputTokens * price.outputPerMillionUsd +
      (price.perCallUsd ?? 0) * 1e6,
  );
}
