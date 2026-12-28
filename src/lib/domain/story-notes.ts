import { randomUUID } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { agentActions, communities, storyNotes } from "@/lib/db/schema";
import type { ReadArticle } from "@/lib/db/schema/sources";
import {
  runFreeChecks,
  runPublicationGate,
  type GateInput,
} from "@/lib/gates/publication-gate";
import { checkNote } from "@/lib/news/note-checks";
import { needsNote, sourceTextOf, type StoryRecord } from "@/lib/news/note-state";
import {
  chooseNoteArticles,
  HEADLINE_ONLY,
  headlineReasons,
  tidyDraft,
  writesNotes,
  type StoryNoteDraft,
} from "@/lib/news/notes";
import { countIndependentSources } from "@/lib/news/origins";
import { loadStories } from "@/lib/news/story-records";
import type { StoryNoteRequest } from "@/lib/providers/types";
import {
  beginAction,
  finishAction,
  gateReportForStorage,
  hasRepairRequest,
  isTerminal,
  lockAction,
  replayResult,
  type ActionResult,
} from "./actions";
import { assertNotPaused, type ServiceContext } from "./context";
import { DomainError } from "./errors";

export interface WriteStoryNoteParams {
  actionKey: string;
  storyId: string;
}

/** The story, if it may have a note now and needs one; otherwise says why not. */
async function loadWaitingStory(storyId: string, ctx: ServiceContext): Promise<StoryRecord> {
  if (!writesNotes(ctx.config)) {
    throw new DomainError("forbidden", "Notes need live mode and feed reading.", {
      code: "notes_off",
    });
  }
  const [story] = await loadStories(ctx.db, { id: storyId });
  if (!story) throw new DomainError("not_found", "Story not found.", { code: "story_gone" });
  if (story.hiddenAt) {
    throw new DomainError("forbidden", "The story is hidden.", { code: "story_hidden" });
  }
  if (!needsNote(story)) {
    throw new DomainError("invalid", "The story needs no note.", { code: "note_not_needed" });
  }
  return story;
}

/**
 * Writes the forum's own note about a story: one paid draft, at most one paid
 * repair, then the publication gate. Whatever comes of it leaves a row in
 * `story_notes`, so a story that stays a headline is paid for once.
 */
export async function writeStoryNote(
  { actionKey, storyId }: WriteStoryNoteParams,
  ctx: ServiceContext,
): Promise<ActionResult> {
  assertNotPaused(ctx.config);

  // A retried key returns the earlier outcome even though the story needs no note any more.
  const [earlier] = await ctx.db
    .select()
    .from(agentActions)
    .where(eq(agentActions.actionKey, actionKey))
    .limit(1);
  const finished = earlier && isTerminal(earlier.status) ? replayResult(earlier) : null;
  if (finished) return finished;

  const story = await loadWaitingStory(storyId, ctx);
  const articles = chooseNoteArticles(story.articles);
  const readArticles = articles.map(({ id, contentHash }) => ({ id, contentHash }));
  // The writer knows the articles as S1, S2...; it could garble a longer id.
  const sources = articles.map((article, index) => ({
    id: `S${index + 1}`,
    ...sourceTextOf(article),
  }));
  const articleIds = new Map(articles.map(({ id }, index) => [`S${index + 1}`, id]));
  const texts = new Map(sources.map((source) => [source.id, source]));
  const independentSources = countIndependentSources(story.articles);
  const active = await ctx.db
    .select()
    .from(communities)
    .where(eq(communities.isActive, true))
    .orderBy(asc(communities.sortOrder), communities.slug);

  const { row: action } = await beginAction(ctx.db, {
    actionKey,
    actionType: "write_note",
    targetId: story.id,
    payload: { readArticles },
  });
  const replay = replayResult(action);
  if (replay) return replay;

  const write = async (repair?: StoryNoteRequest["repair"]): Promise<StoryNoteDraft> => {
    const written = await ctx.providers.notes.writeNote({
      sources,
      communities: active.map(({ slug, name, description }) => ({ slug, name, description })),
      now: ctx.now().toISOString(),
      seed: actionKey,
      maxOutputTokens: ctx.config.budget.generationMaxBilledOutputTokens,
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
    // For a retry, and for the administrator to read when the checks stop it.
    await ctx.db
      .update(agentActions)
      .set({ payload: { readArticles, draft, body: bodyOf(draft) } })
      .where(eq(agentActions.id, action.id));
    return draft;
  };
  const gateInput = (draft: StoryNoteDraft): GateInput => ({
    kind: "story_note",
    body: bodyOf(draft),
    context: { communitySlug: "vesti", communityName: "Vesti", inheritsTopic: true },
    evidence: sources.map(({ id, publisher, title, excerpt, publishedAt }) => ({
      id,
      publisher,
      title,
      summary: excerpt,
      publishedAt,
    })),
    claimedEvidenceIds: draft.points.flatMap(({ sourceIds }) => sourceIds),
    claims: [
      ...draft.points.map(({ text, sourceIds }) => ({ text, evidenceIds: sourceIds })),
      ...(draft.unclear ? [{ text: draft.unclear, evidenceIds: [...texts.keys()] }] : []),
    ],
    seed: actionKey,
  });
  const isHeadlineOnly = (draft: StoryNoteDraft) =>
    headlineReasons(draft.sensitivity, independentSources).length > 0;
  const problemsOf = (draft: StoryNoteDraft) =>
    isHeadlineOnly(draft)
      ? []
      : [
          ...checkNote(draft, texts),
          ...runFreeChecks(gateInput(draft), ctx.config).blocking.map((code) => ({ code })),
        ];

  let draft = storedDraft(action.payload, readArticles) ?? (await write());
  let problems = problemsOf(draft);
  if (
    problems.length > 0 &&
    ctx.config.runtime.maxPaidContentRepairs >= 1 &&
    !(await hasRepairRequest(ctx.db, actionKey))
  ) {
    try {
      draft = await write({ previous: draft, problems });
      problems = problemsOf(draft);
    } catch {
      // The repair is a courtesy: the first draft stays, and its problems stop it.
    }
  }

  const headlineOnly = isHeadlineOnly(draft);
  const report =
    headlineOnly || problems.length > 0
      ? null
      : await runPublicationGate(gateInput(draft), {
          config: ctx.config,
          validator: ctx.providers.validation,
          now: ctx.now(),
          transientValidatorErrors: ctx.transientValidatorErrors,
        });
  const passed = report?.outcome === "pass";
  const codes = headlineOnly
    ? [HEADLINE_ONLY, ...draft.sensitivity.map((reason) => `sensitive:${reason}`)]
    : [...new Set([...problems.map(({ code }) => code), ...(report?.codes ?? [])])];

  return ctx.db.transaction(async (tx) => {
    const now = ctx.now();
    const locked = await lockAction(tx, action.id);
    const late = isTerminal(locked.status) ? replayResult(locked) : null;
    if (late) return late;

    const id = randomUUID();
    await tx.insert(storyNotes).values({
      id,
      storyId: story.id,
      status: passed ? "published" : headlineOnly ? "headline_only" : "rejected",
      // Sentences that did not pass stay with the action, out of the readers' reach.
      points: passed
        ? draft.points.map(({ text, sourceIds }) => ({
            text,
            articleIds: sourceIds.flatMap((source) => articleIds.get(source) ?? []),
          }))
        : [],
      unclear: passed ? draft.unclear : null,
      communityId: active.find(({ slug }) => slug === draft.community)?.id ?? null,
      isPartyPolitical: draft.isPartyPolitical,
      sensitivity: draft.sensitivity,
      codes: passed ? [] : codes,
      readArticles,
      actionId: action.id,
      createdAt: now,
    });
    await finishAction(
      tx,
      action.id,
      {
        status: passed ? "published" : headlineOnly ? "rejected" : "quarantined",
        decisionCodes: codes,
        gateReport: report ? gateReportForStorage(report) : null,
        resultId: passed ? id : null,
      },
      now,
    );
    return passed
      ? { status: "published", id, actionId: action.id, replayed: false }
      : { status: "quarantined", actionId: action.id, codes, replayed: false, report };
  });
}

const bodyOf = ({ points, unclear }: StoryNoteDraft): string =>
  [...points.map(({ text }) => text), ...(unclear ? [unclear] : [])].join("\n");

/** The draft an earlier attempt paid for, unless a publisher has changed a text since. */
function storedDraft(
  payload: Record<string, unknown>,
  readArticles: readonly ReadArticle[],
): StoryNoteDraft | null {
  const stored = payload as { draft?: StoryNoteDraft; readArticles?: ReadArticle[] };
  const sameTexts =
    stored.readArticles?.length === readArticles.length &&
    stored.readArticles.every(
      ({ id, contentHash }, index) =>
        readArticles[index]?.id === id && readArticles[index].contentHash === contentHash,
    );
  return (sameTexts && stored.draft) || null;
}
