import type { storyNotes, threads } from "@/lib/db/schema";
import { lacksVerdict } from "@/lib/gates/publication-gate";
import { publicationTime } from "./dates";
import { chooseNoteArticles, headlineReasons } from "./notes";
import { countIndependentSources, type ArticleOrigin } from "./origins";
import { sensitiveWords, type Sensitivity } from "./sensitivity";
import { findUnknownFacts, type SourceText } from "./text-checks";

/**
 * What the notes of a story are worth now. Publishers change their texts,
 * further articles join and sources are switched off, so a stored note is
 * judged again whenever it is read: by the same rules for the readers' page,
 * for the administrator and for the scheduler.
 */

export type NoteRow = typeof storyNotes.$inferSelect;

/** An article with the publisher's text, which no page shows. */
export interface ArticleRecord extends ArticleOrigin {
  id: string;
  canonicalUrl: string;
  publishedAt: Date;
  publishedDateOnly: boolean;
  /** When the forum first saw it, which can be long after its publication. */
  retrievedAt: Date;
  /** When the forum last saw that its publisher had changed the text. */
  contentChangedAt: Date | null;
  contentHash: string;
}

/** The discussion that a story has for good, even when it is hidden. */
export interface StoryThread {
  id: string;
  title: string;
  status: (typeof threads.$inferSelect)["status"];
  commentCount: number;
}

export interface StoryRecord {
  id: string;
  firstPublishedAt: Date;
  hiddenAt: Date | null;
  noteRemovedAt: Date | null;
  thread: StoryThread | null;
  /** From sources that are on, oldest first. */
  articles: [ArticleRecord, ...ArticleRecord[]];
  /** Every attempt at a note, newest first. */
  notes: NoteRow[];
}

export type NoteState =
  | { kind: "missing" }
  /** The forum does not write about such stories. */
  | { kind: "headline"; reasons: Sensitivity[] }
  /** The checks stopped the last attempt, and there is no earlier note. */
  | { kind: "rejected"; codes: string[] }
  /** The administrator wants no note here. */
  | { kind: "removed" }
  /** The sources no longer say what the note says. */
  | { kind: "outdated" }
  | {
      kind: "shown";
      note: NoteRow;
      /** A publisher changed a text since, but every name and number still stands. */
      textsChanged: boolean;
    };

/** One lively story must not use up the notes of a whole day... */
const MAX_ATTEMPTS = 3;
/** ...but people who discuss it have to hear of what comes after. */
const MAX_ATTEMPTS_DISCUSSED = 6;

export const sourceTextOf = (article: ArticleRecord): SourceText => ({
  publisher: article.publisher,
  credit: article.originCredit,
  title: article.title,
  excerpt: article.excerpt,
  publishedAt: publicationTime(article),
});

export function noteState(story: StoryRecord): NoteState {
  const [latest] = story.notes;
  // A failed attempt says nothing against the note before it.
  const note = story.notes.find(({ status }) => status !== "rejected");
  const labels = new Set([
    ...sensitiveWords(story.articles.flatMap(({ title, excerpt }) => [title, excerpt])),
    ...(note?.sensitivity ?? []),
  ]);
  const reasons = headlineReasons([...labels], countIndependentSources(story.articles));
  if (reasons.length > 0) return { kind: "headline", reasons };
  if (story.noteRemovedAt) return { kind: "removed" };
  // "Headline only" ends when a second source confirms an accusation.
  if (!note || note.status === "headline_only") {
    return latest?.status === "rejected"
      ? { kind: "rejected", codes: latest.codes }
      : { kind: "missing" };
  }

  const current = new Map(story.articles.map((article) => [article.id, article]));
  const textsChanged = note.readArticles.some(
    ({ id, contentHash }) => current.get(id)?.contentHash !== contentHash,
  );
  if (textsChanged && (note !== latest || !stillStands(note, current))) {
    return { kind: "outdated" };
  }
  return { kind: "shown", note, textsChanged };
}

/** Whether every sentence still finds its names and numbers in the sources it was written from. */
function stillStands(note: NoteRow, current: ReadonlyMap<string, ArticleRecord>): boolean {
  const passages = note.points.map(({ text, articleIds }) => ({ text, articleIds }));
  const all = note.readArticles.map(({ id }) => id);
  if (note.unclear) passages.push({ text: note.unclear, articleIds: all });
  return (
    all.every((id) => current.has(id)) &&
    passages.every(({ text, articleIds }) => {
      const sources = articleIds.flatMap((id) => current.get(id) ?? []).map(sourceTextOf);
      const { numbers, names } = findUnknownFacts(text, sources);
      return numbers.length === 0 && names.length === 0;
    })
  );
}

/**
 * Since when there is a report that no attempt at a note has read, be it a new
 * article or a new text of an old one; null when there is none.
 */
export function unreadSince({ articles, notes }: StoryRecord): Date | null {
  const read = notes.flatMap(({ readArticles }) => readArticles);
  const times = chooseNoteArticles(articles).flatMap((article) => {
    const versions = read.filter(({ id }) => id === article.id);
    if (versions.length === 0) return [article.retrievedAt.getTime()];
    if (versions.some(({ contentHash }) => contentHash === article.contentHash)) return [];
    return [(article.contentChangedAt ?? article.retrievedAt).getTime()];
  });
  return times.length > 0 ? new Date(Math.min(...times)) : null;
}

/**
 * Whether there is a report that nobody has read. It may say that people were
 * hurt, so nobody opens a discussion before somebody has read it.
 */
export const hasUnreadReport = (story: StoryRecord): boolean => unreadSince(story) !== null;

/**
 * Whether the story is waiting for a note: it has none, something was reported
 * since the last attempt, or a source behind the present note has changed or is
 * gone. A draft that failed the checks is not tried again on the same texts.
 */
export function needsNote(story: StoryRecord): boolean {
  const state = noteState(story);
  if (state.kind === "headline" || state.kind === "removed") return false;
  const [latest] = story.notes;
  if (!latest) return true;
  const isDiscussed = story.thread?.status === "published";
  const maxAttempts = isDiscussed ? MAX_ATTEMPTS_DISCUSSED : MAX_ATTEMPTS;
  if (story.notes.length >= maxAttempts) return false;
  return (
    latest.status === "headline_only" ||
    lacksVerdict(latest.codes) ||
    hasUnreadReport(story) ||
    (latest.status === "published" &&
      (state.kind === "outdated" || (state.kind === "shown" && state.textsChanged)))
  );
}
