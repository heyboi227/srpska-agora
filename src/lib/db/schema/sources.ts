import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from "drizzle-orm/pg-core";
import type { Sensitivity } from "@/lib/news/sensitivity";
import { accounts } from "./accounts";
import { communities } from "./communities";
import {
  feedReadOutcomeEnum,
  sourceAccessEnum,
  sourceAccessStatusEnum,
  storyNoteStatusEnum,
} from "./enums";

export interface FetchPolicy {
  /** The shortest time between two reads; `news.rssPollMinutes` can only lengthen it. */
  intervalMinutes: number;
  maxItemsPerFetch: number;
  /** Store only links, metadata, and short excerpts; never mirror full articles. */
  storeExcerptsOnly: true;
  /** "link" when only the item's link holds a usable date (YYYYMMDD); absent means the feed's own field. */
  dateSource?: "feed" | "link";
  /** Regular parts of the feed that are not news: opinion, lifestyle, quizzes. */
  leaveOut?: {
    /** How the link's path begins: "/kolumna/". */
    paths?: string[];
    /** How the headline begins, in either script and any case: "Osmosmerka". */
    titles?: string[];
  };
}

/**
 * The source registry. The reviewed facts about each publisher live in
 * `src/lib/news/registry.ts` and are synced into these rows; the switch, the
 * permission note and the reading state belong to the database. Fixture sources
 * are demo data and say so.
 */
export const sources = pgTable("sources", {
  id: uuid().primaryKey().defaultRandom(),
  slug: varchar({ length: 64 }).notNull().unique(),
  publisherName: varchar({ length: 120 }).notNull(),
  websiteUrl: text().notNull(),
  /** Verified feed address; null when the publisher offers no usable feed. */
  feedUrl: text(),
  accessKind: sourceAccessEnum().notNull(),
  accessStatus: sourceAccessStatusEnum().notNull().default("unavailable"),
  category: varchar({ length: 40 }).notNull(),
  language: varchar({ length: 16 }).notNull(),
  ownershipGroup: varchar({ length: 120 }),
  fetchPolicy: jsonb().$type<FetchPolicy>().notNull(),
  isEnabled: boolean().notNull().default(false),
  isFixture: boolean().notNull().default(false),
  /** Serbian note about access conditions and what may be reused. */
  accessNotes: text().notNull().default(""),
  termsUrl: text(),
  /** When a person last checked the feed, its terms and the owner. */
  verifiedAt: date({ mode: "string" }),
  /** The administrator's record of who gave written permission, and when. */
  permissionNote: text().notNull().default(""),

  // Reading state, written only by the feed reader.
  lastSuccessfulFetchAt: timestamp({ withTimezone: true }),
  lastAttemptAt: timestamp({ withTimezone: true }),
  nextFetchAt: timestamp({ withTimezone: true }),
  consecutiveFailures: integer().notNull().default(0),
  /** Stable code; the public pages explain it in Serbian. */
  lastErrorCode: varchar({ length: 60 }),
  /** Technical detail for the administrator. */
  lastError: text(),
  feedEtag: text(),
  feedLastModified: text(),
  robotsCheckedAt: timestamp({ withTimezone: true }),
  robotsAllowed: boolean(),

  createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

/**
 * One event and everything the sources published about it within 48 hours. An
 * article joins a story when it is stored and never moves to another one.
 */
export const stories = pgTable(
  "stories",
  {
    id: uuid().primaryKey().defaultRandom(),
    /** The earliest publication among its articles. It only moves back, so old news stays old. */
    firstPublishedAt: timestamp({ withTimezone: true }).notNull(),
    /** Set while the administrator keeps the story out of the public pages. */
    hiddenAt: timestamp({ withTimezone: true }),
    hiddenByAccountId: uuid().references(() => accounts.id, { onDelete: "set null" }),
    /** Set while the administrator wants no note under it: none is shown and none is written. */
    noteRemovedAt: timestamp({ withTimezone: true }),
    noteRemovedByAccountId: uuid().references(() => accounts.id, { onDelete: "set null" }),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("stories_first_published_idx").on(table.firstPublishedAt)],
);

/**
 * A retrieved item: link, metadata, and a concise Serbian summary. Publication,
 * source update, retrieval, and event times are kept apart so freshness can be
 * judged from publication, never from retrieval.
 */
export const articles = pgTable(
  "articles",
  {
    id: uuid().primaryKey().defaultRandom(),
    sourceId: uuid()
      .notNull()
      .references(() => sources.id, { onDelete: "restrict" }),
    /** Every real article gets one when it is stored; the labelled examples have none. */
    storyId: uuid().references(() => stories.id, { onDelete: "set null" }),
    canonicalUrl: text().notNull().unique(),
    /** The feed's own identifier for the item; it survives a changed link. */
    guid: text(),
    title: text().notNull(),
    /** The forum's own words, on the labelled examples only; a real story has notes instead. */
    summary: text().notNull().default(""),
    /** The start of the publisher's text, for internal use only; never shown. */
    excerpt: text().notNull().default(""),
    /** Who the publisher credits in the feed: an agency, an author, itself. */
    originCredit: varchar({ length: 160 }),
    categories: text().array().notNull().default([]),
    language: varchar({ length: 16 }).notNull(),
    /** The earliest publication time ever seen. A later date in the feed never moves it. */
    publishedAt: timestamp({ withTimezone: true }).notNull(),
    /** The publisher gives only a day; `publishedAt` is then its first minute in Belgrade. */
    publishedDateOnly: boolean().notNull().default(false),
    updatedAtSource: timestamp({ withTimezone: true }),
    /** First seen by the forum. */
    retrievedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    /** Last time the headline or the excerpt changed after the first read. */
    contentChangedAt: timestamp({ withTimezone: true }),
    eventAt: timestamp({ withTimezone: true }),
    isFixture: boolean().notNull().default(false),
    contentHash: varchar({ length: 64 }).notNull(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("articles_source_published_idx").on(table.sourceId, table.publishedAt),
    index("articles_published_idx").on(table.publishedAt),
    index("articles_story_idx").on(table.storyId),
    uniqueIndex("articles_source_guid_idx").on(table.sourceId, table.guid),
    index("articles_source_hash_idx").on(table.sourceId, table.contentHash),
  ],
);

/** A sentence of a note and the articles that say it. */
export interface StoryNotePoint {
  text: string;
  articleIds: string[];
}

/** An article as it was when the note was written; another hash means another text. */
export interface ReadArticle {
  id: string;
  contentHash: string;
}

/**
 * One row per attempt at the forum's own note about a story, whatever came of
 * it. Only what the forum wrote is here, never a publisher's words.
 */
export const storyNotes = pgTable(
  "story_notes",
  {
    id: uuid().primaryKey().defaultRandom(),
    storyId: uuid()
      .notNull()
      .references(() => stories.id, { onDelete: "cascade" }),
    status: storyNoteStatusEnum().notNull(),
    points: jsonb().$type<StoryNotePoint[]>().notNull().default([]),
    /** One sentence on what the sources leave open. */
    unclear: text(),
    /** The community the story suits; null when nothing ties it to Serbia. */
    communityId: uuid().references(() => communities.id, { onDelete: "set null" }),
    isPartyPolitical: boolean().notNull().default(false),
    /** What the story touches that needs care; most of these keep it a headline. */
    sensitivity: text().array().$type<Sensitivity[]>().notNull().default([]),
    /** Why the checks stopped the note. */
    codes: text().array().notNull().default([]),
    /** Every article the writer read, cited or not. */
    readArticles: jsonb().$type<ReadArticle[]>().notNull(),
    actionId: uuid(),
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("story_notes_story_idx").on(table.storyId, table.createdAt)],
);

/** One row per read of a feed, successful or not. */
export const feedReads = pgTable(
  "feed_reads",
  {
    id: uuid().primaryKey().defaultRandom(),
    sourceId: uuid()
      .notNull()
      .references(() => sources.id, { onDelete: "cascade" }),
    startedAt: timestamp({ withTimezone: true }).notNull(),
    durationMs: integer().notNull(),
    outcome: feedReadOutcomeEnum().notNull(),
    httpStatus: integer(),
    bytes: integer(),
    itemsSeen: integer().notNull().default(0),
    itemsNew: integer().notNull().default(0),
    itemsChanged: integer().notNull().default(0),
    /** Usable but not stored: too old, already published under another link, over the cap. */
    itemsSkipped: integer().notNull().default(0),
    /** Not usable: no date, a foreign link, a damaged headline. */
    itemsRejected: integer().notNull().default(0),
    /** Why items were skipped or rejected, as reason code to count. */
    reasons: jsonb().$type<Record<string, number>>().notNull().default({}),
    /** The newest publication time in the feed; shows a feed that works but has gone quiet. */
    newestItemAt: timestamp({ withTimezone: true }),
    errorCode: varchar({ length: 60 }),
    error: text(),
  },
  (table) => [
    index("feed_reads_source_started_idx").on(table.sourceId, table.startedAt),
    index("feed_reads_started_idx").on(table.startedAt),
  ],
);
