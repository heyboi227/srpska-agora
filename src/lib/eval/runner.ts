import {
  BudgetRefusedError,
  PRICE_TABLE,
  actualCostMicros,
  estimateInputTokens,
  estimateUpperBoundMicros,
  findPrice,
} from "@/lib/costs";
import { ProviderCallError, ZERO_USAGE, type Usage } from "@/lib/providers/types";
import type { CallRecord } from "./summary";

/** Thrown to end an evaluation early: the cap is reached, or the gateway refused. */
export class StopRun extends Error {}

/**
 * Keeps an evaluation under its own spending cap, on top of the limits of the
 * cost gateway. A call is made only if the most it can cost still fits, and
 * each one leaves a record, failed calls included.
 */
export class CappedRunner {
  spentMicros = 0;
  stoppedReason: string | null = null;

  constructor(private readonly capMicros: number) {}

  async call<T extends { usage: Usage }>(
    purpose: CallRecord["purpose"],
    provider: { name: string; model: string },
    request: { maxOutputTokens: number },
    send: () => Promise<T>,
  ): Promise<{ result?: T; record: CallRecord }> {
    const price = findPrice(PRICE_TABLE, provider.name, provider.model);
    const estimate = price
      ? estimateUpperBoundMicros(price, estimateInputTokens(request), request.maxOutputTokens)
      : 0;
    if (this.spentMicros + estimate > this.capMicros) {
      this.stop(
        `the next call could cost up to USD ${(estimate / 1e6).toFixed(4)} and would pass the cap (spent USD ${(this.spentMicros / 1e6).toFixed(4)})`,
      );
    }
    const priceMicros = (usage: Usage) => (price ? actualCostMicros(price, usage) : 0);
    try {
      const result = await send();
      const micros = priceMicros(result.usage);
      this.spentMicros += micros;
      return {
        result,
        record: { purpose, usage: result.usage, costUsd: micros / 1e6, incomplete: false },
      };
    } catch (error) {
      if (error instanceof BudgetRefusedError) {
        this.stop(`the cost gateway refused the call (${error.reason})`);
      }
      const failure = error instanceof ProviderCallError ? error : null;
      const usage = failure?.details.usage;
      // An unknown outcome may have cost money: count the full estimate.
      const isAmbiguous = !failure || (failure.billing === "ambiguous" && !usage);
      const micros = isAmbiguous ? estimate : usage ? priceMicros(usage) : 0;
      this.spentMicros += micros;
      return {
        record: {
          purpose,
          usage: usage ?? ZERO_USAGE,
          costUsd: micros / 1e6,
          incomplete: failure?.details.code?.startsWith("incomplete:") ?? false,
          error: error instanceof Error ? error.message.slice(0, 200) : "unknown error",
        },
      };
    }
  }

  private stop(reason: string): never {
    this.stoppedReason = reason;
    throw new StopRun(reason);
  }
}
