import { lacksVerdict } from "@/lib/gates/publication-gate";
import type { CheckedStatement } from "@/lib/providers/types";
import { cyrillicToLatin } from "@/lib/serbian/transliterate";
import { rate, type BarLine, type CallRecord } from "./summary";

/** What the summaries of `npm run eval:notes` and `npm run eval:posts` have in common. */

/** A text written by hand, right or wrong, in front of the paid checker. */
export interface CheckerSample {
  id: string;
  isCorrect: boolean;
  passed: boolean;
  codes: string[];
  /** The checker's own words. */
  explanation: string | null;
  /** Posts only: what it read out of the text before it decided. */
  statements?: CheckedStatement[];
  calls: CallRecord[];
}

export interface CheckerSummary {
  correct: number;
  stopped: string[];
  wrong: number;
  passed: string[];
  /** The provider failed, so these count neither way. */
  unanswered: string[];
}

export function summarizeChecker(samples: readonly CheckerSample[]): CheckerSummary {
  const answered = samples.filter(({ codes }) => !lacksVerdict(codes));
  const correct = answered.filter(({ isCorrect }) => isCorrect);
  const wrong = answered.filter(({ isCorrect }) => !isCorrect);
  return {
    correct: correct.length,
    stopped: correct.filter(({ passed }) => !passed).map(({ id }) => id),
    wrong: wrong.length,
    passed: wrong.filter(({ passed }) => passed).map(({ id }) => id),
    unanswered: samples.filter(({ codes }) => lacksVerdict(codes)).map(({ id }) => id),
  };
}

export const CHECKER_BAR = {
  /** The checker is the second net: one slip among the invented mistakes is allowed. */
  wrongPassed: 1,
  correctPassed: 0.9,
} as const;

export function evaluateChecker(
  noun: string,
  { correct, stopped, wrong, passed }: CheckerSummary,
): BarLine[] {
  return [
    {
      label: `at most one wrong ${noun} gets past the checker (${passed.length} of ${wrong})`,
      pass: wrong > 0 && passed.length <= CHECKER_BAR.wrongPassed,
    },
    {
      label: `at least 90 % of the correct ${noun}s get past it (${allBut(stopped, correct)})`,
      pass: rate(correct - stopped.length, correct) >= CHECKER_BAR.correctPassed,
    },
  ];
}

/** "18 of 20", when two are on the list. */
export const allBut = (exceptions: readonly string[], total: number) =>
  `${total - exceptions.length} of ${total}`;

/** Whether a word of the text begins like this, in either script. */
export function hasWord(text: string, beginning: string): boolean {
  const escaped = beginning.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<!\\p{L})${escaped}`, "iu").test(cyrillicToLatin(text));
}
