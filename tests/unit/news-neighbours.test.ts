import { describe, expect, it } from "vitest";
import { TUNING_NEWS } from "@/fixtures/labelled-news";
import { findNeighbours, tellsOfHarm } from "@/lib/news/neighbours";
import type { ArticleRecord, NoteRow, StoryRecord } from "@/lib/news/note-state";
import { assignStories } from "@/lib/news/stories";

const HOUR = 3_600_000;
const START = Date.UTC(2026, 11, 28);

interface Item {
  source: string;
  title: string;
  excerpt?: string;
  hour?: number;
}

let made = 0;
function article({ source, title, excerpt = "", hour = 0 }: Item): ArticleRecord {
  made += 1;
  const publishedAt = new Date(START + hour * HOUR);
  return {
    id: `article-${made}`,
    sourceId: source,
    publisher: source,
    ownershipGroup: null,
    originCredit: null,
    canonicalUrl: `https://www.${source}.example/${made}`,
    title,
    excerpt,
    publishedAt,
    publishedDateOnly: false,
    retrievedAt: publishedAt,
    contentChangedAt: null,
    contentHash: `hash-${made}`,
  };
}

function story(first: Item, ...more: Item[]): StoryRecord {
  const lead = article(first);
  return {
    id: `story-of-${lead.id}`,
    firstPublishedAt: lead.publishedAt,
    hiddenAt: null,
    noteRemovedAt: null,
    thread: null,
    articles: [lead, ...more.map(article)],
    notes: [],
  };
}

/** Other news of the same days: a word is telling only when few items use it. */
const others = TUNING_NEWS.map((item) => story(item));

const FIRE = {
  source: "dnevnik",
  title: "Požar u skladištu boja kod Šapca",
  excerpt: "Vatrogasci su na terenu od jutra.",
};
const DEATH = {
  source: "portal",
  title: "Šabac: poginuo noćni čuvar",
  excerpt: "Vatra je izbila u skladištu boja.",
  hour: 3,
};

describe("stories that may be about one event", () => {
  const neighbours = (one: StoryRecord, ...rest: StoryRecord[]) =>
    findNeighbours([one], [one, ...rest, ...others]).get(one.id);

  it("are found when the evidence is too weak to join them", () => {
    const [fire, death] = [story(FIRE), story(DEATH)];
    const stories = assignStories(
      [fire, death, ...others].flatMap(({ articles }) =>
        articles.map((item) => ({ ...item, storyId: null })),
      ),
    );
    expect(stories.get(fire.articles[0].id)).not.toBe(stories.get(death.articles[0].id));
    expect(neighbours(fire, death)).toEqual([death]);
    expect(neighbours(death, fire)).toEqual([fire]);
  });

  it("are found through any of their reports, and whoever published them", () => {
    const fire = story({ source: "portal", title: "Gust dim nad Mačvom" }, FIRE);
    const death = story({ ...DEATH, source: "dnevnik" });
    expect(neighbours(fire, death)).toEqual([death]);
  });

  it.each([
    ["the same kind of event elsewhere", "Požar u stanu u Nišu, poginula jedna osoba"],
    ["another event in the same town", "Šabac dobija nov bazen, radovi od marta"],
    ["a headline without a place or a name", "Poginuo noćni čuvar"],
  ])("are not %s", (_, title) => {
    expect(neighbours(story(FIRE), story({ source: "portal", title, hour: 3 }))).toEqual([]);
  });

  it("do not include the story itself", () => {
    expect(neighbours(story(FIRE))).toEqual([]);
  });
});

describe("a story that tells of harm", () => {
  const verdict = (sensitivity: NoteRow["sensitivity"]): StoryRecord => {
    const quiet = story(FIRE);
    const note: NoteRow = {
      id: "note",
      storyId: quiet.id,
      status: "headline_only",
      points: [],
      unclear: null,
      communityId: null,
      isPartyPolitical: false,
      sensitivity,
      codes: [],
      readArticles: quiet.articles.map(({ id, contentHash }) => ({ id, contentHash })),
      actionId: null,
      createdAt: new Date(START + HOUR),
    };
    return { ...quiet, notes: [note] };
  };

  it("says so in the publishers' words or in the verdict of the one who read it", () => {
    expect(tellsOfHarm(story(DEATH))).toBe(true);
    expect(tellsOfHarm(story(FIRE))).toBe(false);
    expect(tellsOfHarm(verdict(["children"]))).toBe(true);
  });

  it("is not one that stays a headline for another reason", () => {
    expect(tellsOfHarm(verdict(["accusation"]))).toBe(false);
    expect(tellsOfHarm(story({ source: "dnevnik", title: "Uhapšen direktor firme" }))).toBe(
      false,
    );
  });
});
