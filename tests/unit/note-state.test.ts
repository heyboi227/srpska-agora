import { describe, expect, it } from "vitest";
import { explainMissingNote } from "@/lib/news/explain";
import {
  hasUnreadReport,
  needsNote,
  noteState,
  unreadSince,
  type ArticleRecord,
  type NoteRow,
  type StoryRecord,
} from "@/lib/news/note-state";
import { toNewsStory } from "@/lib/queries/stories";

/** One invented event, as three publishers tell it. */
const TEXTS = {
  dnevnik: {
    title: "Zatvoren most kod Kanjiže",
    excerpt: "Most na Tisi zatvoren je zbog pukotine u nosaču. Popravka traje 14 dana.",
  },
  portal: {
    title: "Kanjiža: preko mosta tek za dve nedelje",
    excerpt: "Putari su obustavili saobraćaj preko Tise i najavili popravku.",
  },
  radio: {
    title: "Most kod Kanjiže ne radi do 11. januara",
    excerpt: "Do tada je najbliži prelaz kod Sente.",
  },
};

let hour = 0;
function article(publisher: keyof typeof TEXTS, over: Partial<ArticleRecord> = {}) {
  hour += 1;
  const publishedAt = new Date(Date.UTC(2026, 11, 28, hour % 24));
  return {
    id: `article-${publisher}`,
    sourceId: `source-${publisher}`,
    publisher,
    ownershipGroup: null,
    originCredit: null,
    canonicalUrl: `https://www.${publisher}.example/most`,
    publishedAt,
    publishedDateOnly: false,
    retrievedAt: publishedAt,
    contentChangedAt: null,
    contentHash: `hash-${publisher}`,
    ...TEXTS[publisher],
    ...over,
  } satisfies ArticleRecord;
}

function note(over: Partial<NoteRow> = {}): NoteRow {
  return {
    id: "note",
    storyId: "story",
    status: "published",
    points: [
      {
        text: "Most kod Kanjiže je zatvoren zbog pukotine, a popravka traje 14 dana.",
        articleIds: ["article-dnevnik"],
      },
    ],
    unclear: "Nije rečeno kojim putem se do tada prelazi Tisa.",
    communityId: null,
    isPartyPolitical: false,
    sensitivity: [],
    codes: [],
    readArticles: [{ id: "article-dnevnik", contentHash: "hash-dnevnik" }],
    actionId: null,
    createdAt: new Date("2026-12-28T10:00:00Z"),
    ...over,
  };
}

function story(over: Partial<StoryRecord> = {}): StoryRecord {
  return {
    id: "story",
    firstPublishedAt: new Date("2026-12-28T06:00:00Z"),
    hiddenAt: null,
    noteRemovedAt: null,
    thread: null,
    articles: [article("dnevnik")],
    notes: [],
    ...over,
  };
}

const read = (publisher: keyof typeof TEXTS) => ({
  id: `article-${publisher}`,
  contentHash: `hash-${publisher}`,
});
/** The first article and a later one by the same publisher. */
const withUpdate = (): StoryRecord["articles"] => [
  article("dnevnik"),
  article("dnevnik", { id: "article-dnevnik-2", contentHash: "hash-2" }),
];
const rejected = note({ status: "rejected", points: [], codes: ["name_not_in_sources"] });
const judge = (over: Partial<StoryRecord>) => {
  const record = story(over);
  return { state: noteState(record), needs: needsNote(record) };
};

describe("what a story's note is worth now", () => {
  it("a new story waits for its first note", () => {
    expect(judge({})).toEqual({ state: { kind: "missing" }, needs: true });
  });

  it("a note is shown while its sources say the same", () => {
    const written = note();
    expect(judge({ notes: [written] })).toEqual({
      state: { kind: "shown", note: written, textsChanged: false },
      needs: false,
    });
  });

  it("another publisher is a reason for a new note, and the old one stays until then", () => {
    const written = note();
    const { state, needs } = judge({
      articles: [article("dnevnik"), article("portal")],
      notes: [written],
    });
    expect(state).toEqual({ kind: "shown", note: written, textsChanged: false });
    expect(needs).toBe(true);
  });

  it("so is a further report of the same publisher", () => {
    const { state, needs } = judge({ articles: withUpdate(), notes: [note()] });
    expect([state.kind, needs]).toEqual(["shown", true]);
  });

  it("a changed text keeps the note only while its names and numbers stand", () => {
    const changed = (excerpt: string) =>
      judge({
        articles: [article("dnevnik", { excerpt, contentHash: "new" })],
        notes: [note()],
      });
    expect(changed("Most na Tisi je zatvoren, a popravka traje 14 dana.")).toMatchObject({
      state: { kind: "shown", textsChanged: true },
      needs: true,
    });
    expect(changed("Most na Tisi je zatvoren, a popravka traje 30 dana.")).toEqual({
      state: { kind: "outdated" },
      needs: true,
    });
  });

  it("the sentence on what is unclear is judged by everything the writer read", () => {
    const readBoth = note({
      unclear: "Nije poznato kada će se otvoriti prelaz kod Sente.",
      readArticles: [
        { id: "article-dnevnik", contentHash: "hash-dnevnik" },
        { id: "article-radio", contentHash: "hash-radio" },
      ],
    });
    const changed = (excerpt: string) =>
      judge({
        articles: [article("dnevnik"), article("radio", { excerpt, contentHash: "new" })],
        notes: [readBoth],
      }).state.kind;
    expect(changed("Najbliži prelaz je kod Sente.")).toBe("shown");
    expect(changed("Najbliži prelaz je drugde.")).toBe("outdated");
  });

  it("a source that was switched off takes the note with it", () => {
    expect(judge({ articles: [article("portal")], notes: [note()] })).toEqual({
      state: { kind: "outdated" },
      needs: true,
    });
  });

  it("a failed attempt leaves the note before it in place, unless its texts have changed", () => {
    const later = { ...rejected, id: "later" };
    const unchanged = judge({ notes: [later, note()] });
    expect([unchanged.state.kind, unchanged.needs]).toEqual(["shown", false]);
    const changed = judge({
      articles: [
        article("dnevnik", { contentHash: "new", excerpt: "Popravka mosta traje 14 dana." }),
      ],
      notes: [later, note()],
    });
    expect(changed).toEqual({ state: { kind: "outdated" }, needs: true });
  });

  it("a rejected note is tried again only when there is more to read", () => {
    const attempt = { ...rejected, readArticles: [read("dnevnik")] };
    expect(judge({ notes: [attempt] })).toEqual({
      state: { kind: "rejected", codes: ["name_not_in_sources"] },
      needs: false,
    });
    expect(judge({ articles: withUpdate(), notes: [attempt] }).needs).toBe(true);
    const articles: StoryRecord["articles"] = [article("dnevnik"), article("portal")];
    expect(judge({ articles, notes: [attempt] }).needs).toBe(true);
  });

  it("a draft that nobody judged is tried again", () => {
    const attempt = { ...rejected, codes: ["validator_budget_refused"] };
    expect(judge({ notes: [attempt] }).needs).toBe(true);
  });

  it("three attempts are enough, and six while people discuss the story", () => {
    const articles: StoryRecord["articles"] = [article("dnevnik"), article("portal")];
    const attempts = (count: number) => Array.from({ length: count }, () => note());
    const needs = (count: number, status?: "published" | "hidden") =>
      judge({
        articles,
        notes: attempts(count),
        thread: status ? { id: "thread", title: "Most", status, commentCount: 2 } : null,
      }).needs;
    expect([needs(2), needs(3)]).toEqual([true, false]);
    expect([needs(5, "published"), needs(6, "published")]).toEqual([true, false]);
    expect(needs(3, "hidden")).toBe(false);
  });
});

describe("a report that nobody has read", () => {
  it("is one that no attempt was written from, successful or not", () => {
    const unread = (notes: NoteRow[]) =>
      hasUnreadReport(story({ articles: withUpdate(), notes }));
    const readUpdate = { id: "article-dnevnik-2", contentHash: "hash-2" };
    expect(unread([])).toBe(true);
    expect(unread([note()])).toBe(true);
    expect(unread([{ ...rejected, readArticles: [readUpdate] }, note()])).toBe(false);
  });

  it("waits from when it came in, or from when its publisher changed what was read", () => {
    const [cameIn, changedAt] = [8, 11].map((at) => new Date(Date.UTC(2026, 11, 28, at)));
    const since = (contentHash: string, notes: NoteRow[]) => {
      const seen = { retrievedAt: cameIn, contentChangedAt: changedAt, contentHash };
      return unreadSince(story({ articles: [article("dnevnik", seen)], notes }));
    };
    expect(since("new", [])).toEqual(cameIn);
    expect(since("new", [note()])).toEqual(changedAt);
    // Changed and changed back.
    expect(since("hash-dnevnik", [note()])).toBeNull();
  });

  it("does not count when it is more than a note writer reads", () => {
    const articles = Array.from({ length: 8 }, (_, index) =>
      article("dnevnik", { id: `article-${index}`, publishedAt: new Date(index) }),
    );
    const latest = [0, 3, 4, 5, 6, 7].map((index) => ({
      id: `article-${index}`,
      contentHash: "hash-dnevnik",
    }));
    const record = story({
      articles: articles as [ArticleRecord, ...ArticleRecord[]],
      notes: [note({ readArticles: latest })],
    });
    expect(hasUnreadReport(record)).toBe(false);
  });
});

describe("stories that stay a headline", () => {
  it("whatever the note says, once a publisher's text has such words", () => {
    const articles: StoryRecord["articles"] = [
      article("dnevnik"),
      article("portal", { title: "Radnik poginuo na mostu kod Kanjiže" }),
    ];
    const expected = { state: { kind: "headline", reasons: ["victims"] }, needs: false };
    expect(judge({ articles, notes: [note()] })).toEqual(expected);
    expect(judge({ articles })).toEqual(expected);
  });

  it("when the writer said so, for good", () => {
    const headline = note({ status: "headline_only", points: [], sensitivity: ["children"] });
    const articles: StoryRecord["articles"] = [article("dnevnik"), article("portal")];
    expect(judge({ articles, notes: [headline] })).toEqual({
      state: { kind: "headline", reasons: ["children"] },
      needs: false,
    });
  });

  it("an accusation only until a second independent source carries it", () => {
    const headline = note({ status: "headline_only", points: [], sensitivity: ["accusation"] });
    expect(judge({ notes: [headline] })).toEqual({
      state: { kind: "headline", reasons: ["accusation"] },
      needs: false,
    });
    const copy = article("portal", { originCredit: "dnevnik" });
    expect(judge({ articles: [article("dnevnik"), copy], notes: [headline] }).needs).toBe(
      false,
    );
    expect(
      judge({ articles: [article("dnevnik"), article("portal")], notes: [headline] }),
    ).toEqual({ state: { kind: "missing" }, needs: true });
  });

  it("and again when only one is left", () => {
    const written = note({
      sensitivity: ["accusation"],
      readArticles: [
        { id: "article-dnevnik", contentHash: "hash-dnevnik" },
        { id: "article-portal", contentHash: "hash-portal" },
      ],
    });
    const articles: StoryRecord["articles"] = [article("dnevnik"), article("portal")];
    expect(judge({ articles, notes: [written] }).state.kind).toBe("shown");
    expect(judge({ articles: [article("dnevnik")], notes: [written] })).toEqual({
      state: { kind: "headline", reasons: ["accusation"] },
      needs: false,
    });
  });
});

describe("the administrator's word", () => {
  it("a removed note is not shown and no other is written", () => {
    const articles: StoryRecord["articles"] = [article("dnevnik"), article("portal")];
    const removed = { noteRemovedAt: new Date("2026-12-28T11:00:00Z"), articles };
    expect(judge({ ...removed, notes: [note()] })).toEqual({
      state: { kind: "removed" },
      needs: false,
    });
    expect(judge({ ...removed })).toEqual({ state: { kind: "removed" }, needs: false });
  });
});

describe("what readers get of a note", () => {
  it("names a publisher once beside a sentence, however many of its texts say so", () => {
    const articles: StoryRecord["articles"] = [
      article("dnevnik"),
      article("dnevnik", { id: "article-later", contentHash: "hash-later" }),
      article("portal"),
    ];
    const [point] = note().points;
    const written = note({
      points: [{ ...point!, articleIds: articles.map(({ id }) => id) }],
      readArticles: articles.map(({ id, contentHash }) => ({ id, contentHash })),
    });
    expect(toNewsStory(story({ articles, notes: [written] })).note?.points).toEqual([
      { text: point?.text, publishers: ["dnevnik", "portal"] },
    ]);
  });
});

describe("what the administrator reads about a story without a note", () => {
  it("names the reasons for a headline only", () => {
    expect(explainMissingNote({ kind: "headline", reasons: ["victims", "children"] })).toBe(
      "Ostaje samo naslov: stradali, povređeni ili nestali; deca.",
    );
  });

  it.each<[Parameters<typeof explainMissingNote>[0], RegExp]>([
    [{ kind: "rejected", codes: ["copied_text"] }, /nije prošao proveru/],
    [{ kind: "removed" }, /uklonjena/],
    [{ kind: "outdated" }, /promenio tekst/],
  ])("%o", (state, text) => {
    expect(explainMissingNote(state)).toMatch(text);
  });
});
