import { eq, sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { COMMUNITY_FIXTURES } from "@/fixtures/communities";
import { articleIdOf, threadBefore, type PostCase } from "@/fixtures/news-posts";
import { PERSONA_FIXTURES } from "@/fixtures/personas";
import { NOTE_CASES_NOW } from "@/fixtures/story-notes";
import { LATER_NEWS_NOW } from "@/fixtures/story-variants";
import { accounts, communities, personas } from "@/lib/db/schema";
import { SYSTEM_ACTOR, type Actor } from "@/lib/domain/actors";
import { addComment } from "@/lib/domain/comments";
import { createCommunity } from "@/lib/domain/communities";
import { createPersona } from "@/lib/domain/personas";
import { createThread } from "@/lib/domain/threads";
import { framePost, planPosts, storyOf, type PostTask } from "@/lib/eval/post-tasks";
import { executeActionJob } from "@/lib/jobs/handlers";
import type { ActionJobPayload } from "@/lib/jobs/types";
import type { FactItem } from "@/lib/providers/types";
import { testDb } from "./helpers";
import { jobHarness, type JobHarness } from "./jobs-fixture";
import { addArticle, addNote, addStory, newsConfig } from "./news-fixture";

const db = testDb();

/** The story, its thread and everybody in it as real rows, and the job for the task. */
async function planTask(h: JobHarness, task: PostTask): Promise<ActionJobPayload> {
  const services = h.deps().buildContext(h.config);
  const { opening, replies } = threadBefore(task);
  h.clock.set(new Date(NOTE_CASES_NOW.getTime() - 3_600_000));

  const community = COMMUNITY_FIXTURES.find(({ slug }) => slug === task.community)!;
  await createCommunity({ actor: SYSTEM_ACTOR, ...community }, services);
  const [place] = await db
    .select({ id: communities.id })
    .from(communities)
    .where(eq(communities.slug, community.slug));
  const communityId = place!.id;
  // The harness has two personas of its own, and the task may be for their namesakes.
  await db.update(accounts).set({ username: sql`${accounts.username} || '-harness'` });
  await db.update(personas).set({ slug: sql`${personas.slug} || '-harness'` });
  const people = new Map<string, Actor & { kind: "persona" }>();
  for (const { persona } of [task, ...(opening ? [opening, ...replies] : [])]) {
    const fixture = PERSONA_FIXTURES.find(({ slug }) => slug === persona)!;
    const memberships = [{ communitySlug: community.slug, affinity: 3 }];
    const { id, accountId } = await createPersona(
      { actor: SYSTEM_ACTOR, ...fixture, memberships },
      services,
    );
    people.set(persona, { kind: "persona", personaId: id, accountId });
  }

  const { articles, notes } = storyOf(task);
  const news = articles.map(({ publisher, title, excerpt, publishedAt }) => ({
    source: publisher,
    title,
    excerpt,
    at: publishedAt,
  }));
  const known = task.later ? news.slice(0, -1) : news;
  const { storyId, articleIds } = await addStory(db, known);
  const rowOf = (articleId: string) =>
    articleIds[articles.findIndex(({ id }) => id === articleId)]!;
  const write = ({ points, unclear }: (typeof notes)[number]) =>
    addNote(db, {
      storyId,
      communityId,
      points: points.map((point) => ({ ...point, articleIds: point.articleIds.map(rowOf) })),
      unclear,
      createdAt: h.clock.now(),
    });
  await write(notes.at(-1)!);

  const post = ({ id, of, persona, title = "", body, citations }: PostCase) => ({
    actor: people.get(persona)!,
    actionKey: `by-hand:${id}`,
    title,
    body,
    citations: citations.map(({ source, sentence }) => ({
      source: rowOf(articleIdOf(of, source)),
      sentence,
    })),
  });
  const publish = async (create: ReturnType<typeof createThread>) => {
    const result = await create;
    if (result.status !== "published") throw new Error(result.codes.join());
    h.clock.advance(60_000);
    return result.id;
  };
  const threadId =
    opening &&
    (await publish(
      createThread({ ...post(opening), communitySlug: community.slug, storyId }, services),
    ));
  let last: string | null = null;
  for (const reply of threadId ? replies : []) {
    last = await publish(addComment({ ...post(reply), threadId: threadId! }, services));
  }

  h.clock.set(NOTE_CASES_NOW);
  if (task.later) {
    articleIds.push(await addArticle(db, { ...news.at(-1)!, storyId }));
    h.clock.set(LATER_NEWS_NOW);
    await write(notes[0]!);
    last = null;
  }
  h.val.requests.length = 0;
  return h.plan(threadId ? "reply" : "thread", {
    personaId: people.get(task.persona)!.personaId,
    communityId,
    threadId,
    targetType: threadId ? (last ? "comment" : "thread") : null,
    targetId: last ?? threadId ?? storyId,
    intent: task.intent,
  });
}

/**
 * `npm run eval:posts` builds its requests without a forum. The worker has to
 * ask for the same, in the same words, or the evaluation measures something else.
 */
it.each(["tema:tramvaj", "odgovor:tramvaj", "dopuna:tramvaj", "odgovor:koalicija"])(
  "the evaluation asks for %s as the worker does",
  async (id) => {
    const h = await jobHarness(db, { config: newsConfig() });
    const task = planPosts().find((candidate) => candidate.id === id)!;
    const payload = await planTask(h, task);
    expect(await executeActionJob(payload, h.deps())).toMatchObject({ outcome: "published" });

    const { request, setting, discussion } = framePost(task, h.config, payload.actionKey);
    const persona = { ...request.persona, id: payload.personaId };
    expect(h.gen.requests).toEqual([{ ...request, persona }]);

    // The rows have ids of their own.
    const withoutId = ({ id: _, ...fact }: FactItem) => fact;
    const [check] = h.val.requests;
    expect(check).toMatchObject({ kind: setting.kind, seed: setting.seed });
    expect(check?.context).toEqual(setting.context);
    expect(check?.evidence.map(withoutId)).toEqual(discussion.brief.facts.map(withoutId));
    expect(check?.news).toEqual({ unclear: discussion.thread.unclear });
  },
);
