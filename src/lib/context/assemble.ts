import { and, desc, eq, notInArray } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { comments, communities, personas, threads } from "@/lib/db/schema";
import type { Discussion } from "@/lib/domain/discussions";
import { DomainError } from "@/lib/domain/errors";
import { getLatestSummary } from "@/lib/domain/summaries";
import type {
  ConversationTurn,
  GenerationPurpose,
  GenerationRequest,
  PersonaBrief,
  Speaker,
} from "@/lib/providers/types";
import { fitContextSections, oneLine, sectionSizes, type ContextSections } from "./budget";
import { loadThreadFacts, presentFacts, type FactNames } from "./facts";
import { CONTEXT_LIMITS, type ContextLimits } from "./limits";
import { selectPersonaMemories } from "./memory";
import { briefPersona, speakerOf } from "./persona";

export { CONTEXT_LIMITS, type ContextLimits };

export interface AssembleParams {
  purpose: GenerationPurpose;
  personaId: string;
  communityId: string;
  threadId?: string | null;
  parentCommentId?: string | null;
  /** Revision target. */
  targetType?: "thread" | "comment" | null;
  targetId?: string | null;
  revisionReason?: string | null;
  topicHint?: string | null;
  /** Whether the persona may argue from its political convictions. */
  takesSides: boolean;
  /**
   * Set in a thread about a news story, whose facts then take the place of all
   * others. They come on top of the budget; the limits of the note bound them.
   */
  discussion?: Discussion | null;
}

export interface AssembledContext {
  persona: PersonaBrief;
  context: GenerationRequest["context"];
  factNames: FactNames;
  stats: { sections: Record<string, number>; totalChars: number; trimmed: string[] };
}

/**
 * Builds the bounded context for one generation from published content only.
 * Nothing from other threads is included except the persona's own memory.
 */
export async function assembleGenerationContext(
  db: DbOrTx,
  params: AssembleParams,
  now: Date,
  limits: ContextLimits = CONTEXT_LIMITS,
): Promise<AssembledContext> {
  const personaRows = await db
    .select()
    .from(personas)
    .where(eq(personas.id, params.personaId))
    .limit(1);
  const personaRow = personaRows[0];
  if (!personaRow) throw new DomainError("not_found", "Persona not found.");
  const persona = briefPersona(personaRow, params);

  const communityRows = await db
    .select()
    .from(communities)
    .where(eq(communities.id, params.communityId))
    .limit(1);
  const communityRow = communityRows[0];
  if (!communityRow) throw new DomainError("not_found", "Community not found.");

  // A revision names its target; the thread follows from it when not given.
  let threadId = params.threadId ?? null;
  let currentBody: string | undefined;
  if (params.targetType && params.targetId) {
    if (params.targetType === "thread") {
      threadId ??= params.targetId;
      const rows = await db
        .select({ body: threads.body, status: threads.status })
        .from(threads)
        .where(eq(threads.id, params.targetId))
        .limit(1);
      if (rows[0]?.status !== "published") {
        throw new DomainError("not_found", "Revision target not found or not published.");
      }
      currentBody = rows[0].body;
    } else {
      const rows = await db
        .select({ body: comments.body, status: comments.status, threadId: comments.threadId })
        .from(comments)
        .where(eq(comments.id, params.targetId))
        .limit(1);
      if (rows[0]?.status !== "published") {
        throw new DomainError("not_found", "Revision target not found or not published.");
      }
      currentBody = rows[0].body;
      threadId ??= rows[0].threadId;
    }
  }

  let threadTitle: string | undefined;
  let threadBody: string | undefined;
  let threadAuthor: Speaker | undefined;
  let threadSummary: string | undefined;
  let parentChain: ConversationTurn[] = [];
  let recentComments: ConversationTurn[] = [];
  let facts: Awaited<ReturnType<typeof loadThreadFacts>> = [];

  if (threadId) {
    const threadRows = await db
      .select({
        title: threads.title,
        body: threads.body,
        status: threads.status,
        communityId: threads.communityId,
        displayName: personas.displayName,
        politics: personas.politics,
      })
      .from(threads)
      .innerJoin(personas, eq(personas.id, threads.authorPersonaId))
      .where(eq(threads.id, threadId))
      .limit(1);
    const thread = threadRows[0];
    if (!thread || thread.communityId !== params.communityId) {
      throw new DomainError("not_found", "Thread not found in this community.");
    }
    if (thread.status !== "published") {
      throw new DomainError("forbidden", "Context is only built for published threads.");
    }
    threadTitle = thread.title;
    // Replies need the post they answer; the thread is published, so its body is too.
    if (params.purpose === "reply") {
      threadBody = oneLine(thread.body, limits.threadBody);
      threadAuthor = speakerOf(thread, params);
    }

    const summary = await getLatestSummary(db, threadId);
    if (summary) threadSummary = oneLine(summary.body, limits.summary);

    // Walk up from the parent; a comment that is not published ends the chain.
    const chainIds: string[] = [];
    const chainNewestFirst: ConversationTurn[] = [];
    let cursor = params.parentCommentId ?? null;
    while (cursor && chainNewestFirst.length < limits.parentChainItems) {
      const rows = await db
        .select({
          parentCommentId: comments.parentCommentId,
          body: comments.body,
          status: comments.status,
          threadId: comments.threadId,
          displayName: personas.displayName,
          politics: personas.politics,
        })
        .from(comments)
        .innerJoin(personas, eq(personas.id, comments.authorPersonaId))
        .where(eq(comments.id, cursor))
        .limit(1);
      const row = rows[0];
      if (!row || row.threadId !== threadId || row.status !== "published") break;
      chainIds.push(cursor);
      chainNewestFirst.push({
        ...speakerOf(row, params),
        body: oneLine(row.body, limits.parentChainItemChars),
      });
      cursor = row.parentCommentId;
    }
    parentChain = chainNewestFirst.reverse();

    const recent = await db
      .select({
        body: comments.body,
        displayName: personas.displayName,
        politics: personas.politics,
      })
      .from(comments)
      .innerJoin(personas, eq(personas.id, comments.authorPersonaId))
      .where(
        and(
          eq(comments.threadId, threadId),
          eq(comments.status, "published"),
          chainIds.length > 0 ? notInArray(comments.id, chainIds) : undefined,
        ),
      )
      .orderBy(desc(comments.createdAt), desc(comments.id))
      .limit(limits.recentComments);
    recentComments = recent
      .map((row) => ({
        ...speakerOf(row, params),
        body: oneLine(row.body, limits.recentCommentChars),
      }))
      .reverse();

    if (!params.discussion) {
      facts = await loadThreadFacts(db, threadId, limits.facts, limits.factSummaryChars);
    }
  }

  const memory = await selectPersonaMemories(
    db,
    {
      personaId: params.personaId,
      threadId,
      communityId: params.communityId,
      now,
    },
    {
      items: limits.memoryItems,
      totalChars: limits.memoryTotalChars,
      itemChars: limits.memoryItemChars,
    },
  );

  const raw: ContextSections = {
    community: {
      slug: communityRow.slug,
      name: communityRow.name,
      description: oneLine(communityRow.description, limits.community),
    },
    threadTitle,
    threadBody,
    parentChain,
    currentBody,
    revisionReason: currentBody ? (params.revisionReason ?? undefined) : undefined,
    threadSummary,
    facts,
    recentComments,
    memory,
    topicHint: params.topicHint ?? undefined,
  };
  const fitted = fitContextSections(raw, limits.totalChars);
  const s = fitted.sections;

  const context: GenerationRequest["context"] = { community: s.community };
  if (s.topicHint) context.topicHint = s.topicHint;
  if (s.threadTitle) context.threadTitle = s.threadTitle;
  if (s.threadBody) {
    context.threadBody = s.threadBody;
    context.threadAuthor = threadAuthor;
  }
  if (s.threadSummary) context.threadSummary = s.threadSummary;
  if (s.parentChain.length > 0) context.parentChain = s.parentChain;
  if (s.recentComments.length > 0) context.recentComments = s.recentComments;
  const { names, facts: named, story } = presentFacts(s.facts, params.discussion);
  if (story) context.story = story;
  if (named && named.length > 0) context.facts = named;
  if (s.memory.length > 0) context.memory = s.memory;
  if (s.currentBody) context.currentBody = s.currentBody;
  if (s.revisionReason) context.revisionReason = s.revisionReason;

  const sections = sectionSizes(s);
  return {
    persona,
    context,
    factNames: names,
    stats: {
      sections,
      totalChars: Object.values(sections).reduce((sum, size) => sum + size, 0),
      trimmed: fitted.trimmed,
    },
  };
}
