"use client";

import { useActionState } from "react";
import {
  savePermissionAction,
  testFeedAction,
  type FeedTestState,
  type PermissionState,
} from "@/app/admin/izvori/actions";
import { Button } from "@/components/ui/button";
import { Label, Textarea } from "@/components/ui/input";

const noTest: FeedTestState = {};
const noChange: PermissionState = {};

/** Reads the feed once and shows what the forum would take from it. */
export function FeedTest({ sourceId, publisher }: { sourceId: string; publisher: string }) {
  const [state, formAction, pending] = useActionState(testFeedAction, noTest);
  return (
    <div className="flex flex-col gap-3">
      <form action={formAction}>
        <input type="hidden" name="sourceId" value={sourceId} />
        <Button type="submit" size="sm" variant="secondary" disabled={pending}>
          {pending ? "Proveravam…" : "Proveri kanal"}
          <span className="sr-only"> za izvor {publisher}</span>
        </Button>
      </form>
      <div role="status" className="text-sm empty:hidden">
        {!pending && state.error && (
          <div className="rounded-md border border-danger/50 px-3 py-2">
            <p>{state.error.explanation}</p>
            {state.error.detail && (
              <p className="mt-1 font-mono text-xs break-words text-text-muted">
                {state.error.detail}
              </p>
            )}
          </div>
        )}
        {!pending && state.facts && (
          <div className="flex flex-col gap-2 rounded-md border border-border bg-surface-muted px-3 py-2">
            <p className="font-medium">
              Provera {state.checkedAt}. Ništa od ovoga nije sačuvano.
            </p>
            <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[160px_1fr]">
              {state.facts.map((fact) => (
                <div key={fact.label} className="contents">
                  <dt className="text-text-muted">{fact.label}</dt>
                  <dd className="break-words">{fact.value}</dd>
                </div>
              ))}
            </dl>
            <ul className="flex flex-col gap-1">
              {state.samples?.map((sample) => (
                <li key={sample.url} className="break-words">
                  <a href={sample.url} rel="noopener noreferrer nofollow" target="_blank">
                    {sample.title}
                  </a>{" "}
                  <span className="text-xs text-text-muted">{sample.published}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}

/** The record of a written permission, without which the source cannot be switched on. */
export function PermissionForm({ sourceId, note }: { sourceId: string; note: string }) {
  const [state, formAction, pending] = useActionState(savePermissionAction, noChange);
  const fieldId = `saglasnost-${sourceId}`;
  return (
    <form action={formAction} className="flex flex-col gap-2">
      <input type="hidden" name="sourceId" value={sourceId} />
      <div>
        <Label htmlFor={fieldId}>Pisana saglasnost izdavača</Label>
        <Textarea
          id={fieldId}
          name="note"
          key={note}
          defaultValue={note}
          maxLength={1000}
          className="min-h-16"
          placeholder="Ko je dao saglasnost, kada, za šta i gde je poruka sačuvana"
        />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" variant="secondary" disabled={pending}>
          Sačuvaj saglasnost
        </Button>
        {note && (
          <Button
            type="submit"
            name="intent"
            value="remove"
            size="sm"
            variant="danger"
            disabled={pending}
          >
            Obriši saglasnost i isključi izvor
          </Button>
        )}
        <span role="status" className="text-xs">
          {state.error && <span className="text-danger">{state.error}</span>}
          {state.saved && <span className="text-ok">Sačuvano.</span>}
        </span>
      </div>
    </form>
  );
}
