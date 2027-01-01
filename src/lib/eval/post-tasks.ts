import { COMMUNITY_FIXTURES } from "@/fixtures/communities";
import {
  BAD_POSTS,
  GOOD_POSTS,
  articleIdOf,
  newsThreadOf,
  personaOf,
  storyRecordOf,
  threadBefore,
  type PostCase,
  type PostPlace,
} from "@/fixtures/news-posts";
import { PERSONA_FIXTURES } from "@/fixtures/personas";
import { NOTE_CASES, NOTE_CASES_NOW } from "@/fixtures/story-notes";
import {
  LATER_NEWS,
  LATER_NEWS_NOW,
  storyAfter,
  type LaterNews,
} from "@/fixtures/story-variants";
import type { AgoraConfig } from "@/lib/config/schema";
import { oneLine } from "@/lib/context/budget";
import { presentFacts, type FactNames } from "@/lib/context/facts";
import { CONTEXT_LIMITS } from "@/lib/context/limits";
import { briefPersona, speakerOf, voiceOf } from "@/lib/context/persona";
import type { PostDraft, PostSetting } from "@/lib/domain/compose-post";
import type { Discussion } from "@/lib/domain/discussions";
import { excerpt } from "@/lib/domain/text";
import type { StoryRecord } from "@/lib/news/note-state";
import { newFacts, storyBrief, type StoryBrief } from "@/lib/news/story-brief";
import type { ConversationTurn, GenerationRequest, Intent } from "@/lib/providers/types";

/**
 * What `npm run eval:posts` asks the model to write about the invented stories,
 * and the same frame around it that the forum would build: the thread so far,
 * the story as the personas get to know it, and what the gate has to know.
 */

export interface PostTask extends PostPlace {
  community: string;
  intent: Intent;
  /** Reported after the thread was opened. */
  later?: LaterNews;
}

const THREAD_INTENTS: readonly Intent[] = ["introduce_topic", "ask_question"];
const COMMENT_INTENTS: readonly Intent[] = ["add_context", "ask_question"];
const ANSWER_INTENTS: readonly Intent[] = [
  "answer_question",
  "add_context",
  "disagree",
  "alternative_interpretation",
];

/**
 * A thread about every story that belongs to a community, a reply in every thread
 * written by hand, and another reply where something new has been reported since.
 */
export function planPosts(): PostTask[] {
  const written = new Map<string, number>();
  /** The member who has written least; among equals, the one most at home there. */
  const nextWriter = (community: string, inThread: readonly string[] = []): string => {
    const [next] = PERSONA_FIXTURES.flatMap(({ slug, memberships }) => {
      const membership = memberships.find(({ communitySlug }) => communitySlug === community);
      if (!membership || inThread.includes(slug)) return [];
      return [{ slug, affinity: membership.affinity, posts: written.get(slug) ?? 0 }];
    }).sort((a, b) => a.posts - b.posts || b.affinity - a.affinity);
    if (!next) throw new Error(`Nobody is left to write in "${community}".`);
    written.set(next.slug, next.posts + 1);
    return next.slug;
  };
  const inTurn = (intents: readonly Intent[], index: number) =>
    intents[index % intents.length] ?? "add_context";

  const threadAbout = (of: string) => {
    const community = NOTE_CASES.find(({ id }) => id === of)?.expected.communities?.[0];
    if (!community) throw new Error(`The story "${of}" belongs to no community.`);
    return { of, community, persona: nextWriter(community) };
  };
  const replyIn = (opening: PostCase) => {
    const { of, community, id } = opening;
    const { replies } = threadBefore({ ...opening, in: id });
    const authors = [opening, ...replies].map(({ persona }) => persona);
    return { in: id, of, community, persona: nextWriter(community, authors), replies };
  };

  const openings = GOOD_POSTS.filter((post) => !post.in);
  return [
    ...NOTE_CASES.filter(({ note, expected }) => note && expected.communities).map(
      ({ id }, index) => ({
        id: `tema:${id}`,
        ...threadAbout(id),
        intent: inTurn(THREAD_INTENTS, index),
      }),
    ),
    ...openings.map((opening, index) => {
      const { replies, ...place } = replyIn(opening);
      const intents = replies.length > 0 ? ANSWER_INTENTS : COMMENT_INTENTS;
      return { id: `odgovor:${opening.id}`, ...place, intent: inTurn(intents, index) };
    }),
    ...LATER_NEWS.map((later) => {
      const opening = openings.find(({ of }) => of === later.of);
      if (!opening) throw new Error(`Nobody has opened a thread about "${later.of}".`);
      const { replies: _, ...place } = replyIn(opening);
      return { id: `dopuna:${later.of}`, ...place, intent: "add_context" as const, later };
    }),
  ];
}

/** A story, as it was or with something new. */
export type StoryVariant = Pick<PostTask, "of" | "later">;

export const storyOf = ({ of, later }: StoryVariant): StoryRecord =>
  later ? storyAfter(later) : storyRecordOf(of);

export function briefOf(variant: StoryVariant): StoryBrief {
  const brief = storyBrief(storyOf(variant));
  if (!brief) throw new Error(`The forum may not discuss the story "${variant.of}".`);
  return brief;
}

/** Later news is told to the whole thread, everything else to whoever spoke last. */
export function answeredPost(task: PostTask): PostCase | null {
  const { opening, replies } = threadBefore(task);
  return (task.later ? undefined : replies.at(-1)) ?? opening;
}

export interface FramedPost {
  request: GenerationRequest;
  names: FactNames;
  setting: PostSetting;
  discussion: Discussion;
  now: Date;
}

/** The task as the worker would put it to the writer, and as the gate would judge the answer. */
export function framePost(task: PostTask, config: AgoraConfig, seed: string): FramedPost {
  const { opening, replies } = threadBefore(task);
  const community = COMMUNITY_FIXTURES.find(({ slug }) => slug === task.community);
  const persona = PERSONA_FIXTURES.find(({ slug }) => slug === task.persona);
  if (!community || !persona) throw new Error(`The task "${task.id}" has no author or place.`);

  const takesSides = config.personas.takePoliticalSides;
  const now = task.later ? LATER_NEWS_NOW : NOTE_CASES_NOW;
  const brief = briefOf(task);
  const since = { openedAt: NOTE_CASES_NOW, cited: [] };
  const discussion: Discussion = {
    brief,
    thread: { ...newsThreadOf(task, { takesSides }), unclear: brief.unclear },
    newArticleIds: new Set(
      opening ? newFacts(storyOf(task), brief, since).map(({ id }) => id) : [],
    ),
  };
  const { names, story } = presentFacts([], discussion);

  const answered = answeredPost(task);
  const parent = replies.find((reply) => reply === answered);
  const authorOf = (post: PostCase) => speakerOf(personaOf(post.persona), { takesSides });
  const turnsOf = (posts: readonly PostCase[], max: number): ConversationTurn[] | undefined =>
    posts.length > 0
      ? posts.map((post) => ({ ...authorOf(post), body: oneLine(post.body, max) }))
      : undefined;
  const author = briefPersona({ id: persona.slug, ...persona }, { takesSides });
  return {
    request: {
      purpose: opening ? "reply" : "thread",
      persona: author,
      intent: task.intent,
      context: {
        community: {
          slug: community.slug,
          name: community.name,
          description: oneLine(community.description, CONTEXT_LIMITS.community),
        },
        threadTitle: opening?.title,
        threadBody: opening ? oneLine(opening.body, CONTEXT_LIMITS.threadBody) : undefined,
        threadAuthor: opening ? authorOf(opening) : undefined,
        parentChain: turnsOf(parent ? [parent] : [], CONTEXT_LIMITS.parentChainItemChars),
        recentComments: turnsOf(
          replies.filter((reply) => reply !== parent),
          CONTEXT_LIMITS.recentCommentChars,
        ),
        story,
      },
      now: now.toISOString(),
      seed,
      maxOutputTokens: config.budget.generationMaxBilledOutputTokens,
      maxBodyCharacters: opening
        ? config.content.maxCommentCharacters
        : config.content.maxThreadCharacters,
    },
    names,
    setting: {
      kind: opening ? "comment" : "thread",
      voice: voiceOf(author),
      context: {
        communitySlug: community.slug,
        communityName: community.name,
        inheritsTopic: true,
        threadTitle: opening?.title,
        parentExcerpt: parent && excerpt(parent.body, 300),
      },
      news: discussion.thread,
      seed,
    },
    discussion,
    now,
  };
}

/** A post written by hand, to put in front of the paid checker. */
export interface WrittenPost {
  id: string;
  isCorrect: boolean;
  task: PostTask;
  draft: PostDraft;
}

/**
 * All the good ones, and the bad ones that no free check stops. A post that
 * takes a side is good only while the personas may.
 */
export function handWrittenPosts({
  personas: { takePoliticalSides },
}: Pick<AgoraConfig, "personas">): WrittenPost[] {
  const byHand = (post: PostCase) => {
    const { of, title, body, citations } = post;
    return {
      task: { ...post, intent: "add_context" as const },
      draft: {
        title,
        body,
        citations: citations.map(({ source, sentence }) => ({
          source: articleIdOf(of, source),
          sentence,
        })),
      },
    };
  };
  return [
    ...GOOD_POSTS.map((post) => ({
      id: `dobra:${post.id}`,
      isCorrect: takePoliticalSides || !post.takesSide,
      ...byHand(post),
    })),
    ...BAD_POSTS.filter(({ stoppedBy }) => stoppedBy === null).map((post) => ({
      id: `losa:${post.id}`,
      isCorrect: false,
      ...byHand(post),
    })),
  ];
}
