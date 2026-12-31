"use client";

import { useActionState } from "react";
import type { ModerationState } from "@/app/admin/actions";
import { moderateStoryAction } from "@/app/admin/vesti/actions";
import { Button } from "@/components/ui/button";

const initial: ModerationState = {};

/**
 * Hides a news story or brings it back. A thread disappears with its story, so
 * then a public explanation is asked. The server action checks the session.
 */
export function StoryModeration({
  storyId,
  headline,
  isHidden,
  hasThread,
}: {
  storyId: string;
  headline: string;
  isHidden: boolean;
  /** Readers can open a thread about the story. */
  hasThread: boolean;
}) {
  const [state, formAction, pending] = useActionState(moderateStoryAction, initial);
  const field = `obrazlozenje-${storyId}`;
  return (
    <form action={formAction} className="flex shrink-0 flex-wrap items-center gap-2 text-xs">
      <input type="hidden" name="storyId" value={storyId} />
      <input type="hidden" name="action" value={isHidden ? "restore" : "hide"} />
      {hasThread && (
        <>
          <label className="sr-only" htmlFor={field}>
            Obrazloženje skrivanja
          </label>
          <input
            id={field}
            name="explanation"
            required
            minLength={10}
            defaultValue={state.explanation}
            placeholder="Obrazloženje na srpskom (javno)"
            className="h-8 min-w-56 flex-1 rounded-md border border-border bg-bg px-2 text-xs text-text"
          />
        </>
      )}
      <Button
        type="submit"
        size="sm"
        variant={isHidden ? "secondary" : "danger"}
        disabled={pending}
      >
        {isHidden ? "Vrati vest" : hasThread ? "Sakrij vest i temu" : "Sakrij vest"}
        <span className="sr-only"> „{headline}“</span>
      </Button>
      {state.error && <span className="w-full text-danger">{state.error}</span>}
    </form>
  );
}
