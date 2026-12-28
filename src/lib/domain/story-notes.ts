import { randomUUID } from "node:crypto";
import { asc, eq } from "drizzle-orm";
import { agentActions, communities, stories, storyNotes } from "@/lib/db/schema";
import type { ReadArticle } from "@/lib/db/schema/sources";
import { composeNote, noteBody } from "@/lib/news/compose-note";
import { needsNote, sourceTextOf, type StoryRecord } from "@/lib/news/note-state";
import { chooseNoteArticles, writesNotes, type StoryNoteDraft } from "@/lib/news/notes";
import { countIndependentSources } from "@/lib/news/origins";
import { loadStories } from "@/lib/news/story-records";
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

/** Only a stopped draft is worth the administrator's look; a headline is a decision. */
const ACTION_STATUS = {
  published: "published",
  headline_only: "rejected",
  rejected: "quarantined",
} as const;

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
  const [story] = await loadStories(ctx.db, eq(stories.id, storyId));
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

  // The writer knows the articles as S1, S2...; it could garble a longer id.
  const byName = new Map(articles.map((article, index) => [`S${index + 1}`, article]));
  const { draft, outcome, codes, problems, report } = await composeNote(
    {
      sources: [...byName].map(([id, article]) => ({ id, ...sourceTextOf(article) })),
      communities: active.map(({ slug, name, description }) => ({ slug, name, description })),
      independentSources: countIndependentSources(story.articles),
      seed: actionKey,
    },
    {
      config: ctx.config,
      writer: ctx.providers.notes,
      validator: ctx.providers.validation,
      now: ctx.now(),
      transientValidatorErrors: ctx.transientValidatorErrors,
      earlierDraft: storedDraft(action.payload, readArticles),
      mayRepair: async () => !(await hasRepairRequest(ctx.db, actionKey)),
      // For a retry, and for the administrator to read when the checks stop it.
      onDraft: async (draft) => {
        await ctx.db
          .update(agentActions)
          .set({ payload: { readArticles, draft, body: noteBody(draft) } })
          .where(eq(agentActions.id, action.id));
      },
    },
  );
  const passed = outcome === "published";

  return ctx.db.transaction(async (tx) => {
    const now = ctx.now();
    const locked = await lockAction(tx, action.id);
    const late = isTerminal(locked.status) ? replayResult(locked) : null;
    if (late) return late;

    const id = randomUUID();
    await tx.insert(storyNotes).values({
      id,
      storyId: story.id,
      status: outcome,
      // Sentences that did not pass stay with the action, out of the readers' reach.
      points: passed
        ? draft.points.map(({ text, sourceIds }) => ({
            text,
            articleIds: sourceIds.flatMap((name) => byName.get(name)?.id ?? []),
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
        status: ACTION_STATUS[outcome],
        decisionCodes: codes,
        gateReport: report ? gateReportForStorage(report) : { problems },
        resultId: passed ? id : null,
      },
      now,
    );
    return passed
      ? { status: "published", id, actionId: action.id, replayed: false }
      : { status: "quarantined", actionId: action.id, codes, replayed: false, report };
  });
}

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
