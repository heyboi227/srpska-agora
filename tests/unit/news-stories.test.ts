import { describe, expect, it } from "vitest";
import { CONTROL_NEWS, TUNING_NEWS, type LabelledNews } from "@/fixtures/labelled-news";
import { describeCoverage } from "@/lib/news/explain";
import { countIndependentSources, type ArticleOrigin } from "@/lib/news/origins";
import { rankStories } from "@/lib/news/ranking";
import { assignStories, type GroupableArticle } from "@/lib/news/stories";

const HOUR = 3_600_000;
const START = Date.UTC(2026, 11, 28);

interface Item {
  source: string;
  title: string;
  hour?: number;
  excerpt?: string;
  dateOnly?: boolean;
  storyId?: string;
}

let made = 0;
function article(item: Item): GroupableArticle {
  made += 1;
  return {
    id: `article-${String(made).padStart(5, "0")}`,
    sourceId: item.source,
    title: item.title,
    excerpt: item.excerpt ?? "",
    publishedAt: new Date(START + (item.hour ?? 0) * HOUR),
    publishedDateOnly: item.dateOnly ?? false,
    storyId: item.storyId ?? null,
  };
}

describe("grouping measured on invented, labelled headlines", () => {
  /**
   * Groups the headlines as the reader would, hour by hour, then compares every
   * pair: how many belong together, and how many of the joined ones are right.
   */
  function measure(news: readonly LabelledNews[]) {
    const all = news.map((item) => ({ label: item.story, hour: item.hour, ...article(item) }));
    const known: typeof all = [];
    for (let hour = 0; known.length < all.length; hour += 1) {
      const arrived = all.filter((item) => Math.floor(item.hour) === hour);
      const stories = assignStories([...known, ...arrived]);
      for (const item of arrived) {
        known.push({ ...item, storyId: stories.get(item.id) ?? null });
      }
    }
    let belong = 0;
    let joined = 0;
    let right = 0;
    for (const [index, a] of known.entries()) {
      for (const b of known.slice(index + 1)) {
        const isSame = a.label === b.label;
        const isJoined = a.storyId === b.storyId;
        if (isSame) belong += 1;
        if (isJoined) joined += 1;
        if (isSame && isJoined) right += 1;
      }
    }
    return { found: right / belong, precision: right / joined };
  }

  it("at least 95 % of the joined pairs are right, and most pairs are found", () => {
    const everything = measure([...CONTROL_NEWS, ...TUNING_NEWS]);
    expect(everything.precision).toBeGreaterThanOrEqual(0.95);
    expect(everything.found).toBeGreaterThanOrEqual(0.7);
  });

  it("the headlines it was not tuned on are joined as well", () => {
    const control = measure(CONTROL_NEWS);
    expect(control.precision).toBeGreaterThanOrEqual(0.95);
    expect(control.found).toBeGreaterThanOrEqual(0.65);
  });
});

describe("which headlines make one story", () => {
  /** Other news of the same days: a word is telling only when few items use it. */
  const others = TUNING_NEWS.map((item) => article({ ...item, storyId: item.story }));

  /** The stories of the given items, by number: [0, 0, 1] when the last one stands alone. */
  function group(items: Item[]): number[] {
    const own = items.map(article);
    const assigned = assignStories([...others, ...own]);
    const ids = own.map((item) => item.storyId ?? assigned.get(item.id));
    const distinct = [...new Set(ids)];
    return ids.map((id) => distinct.indexOf(id));
  }

  const manuscript = {
    source: "dnevnik",
    title: "Biblioteka u Boru dobila stari rukopis iz Dubrovnika",
  };

  it("the same event in the other script and in other cases", () => {
    expect(
      group([
        manuscript,
        {
          source: "radio",
          title: "Рукопис из Дубровника предат библиотеци у Бору",
          hour: 3,
        },
      ]),
    ).toEqual([0, 0]);
  });

  it("not the same kind of event in another town", () => {
    expect(
      group([
        { source: "dnevnik", title: "Požar u školi u Sjenici, učenici evakuisani" },
        { source: "portal", title: "Požar u školi u Loznici, učenici evakuisani" },
      ]),
    ).toEqual([0, 1]);
  });

  it("not statements by different people about the same thing", () => {
    expect(
      group([
        { source: "dnevnik", title: "Jovan Maslar: Besplatni udžbenici za sve đake" },
        { source: "portal", title: "Sanja Lukić: Besplatni udžbenici za sve đake" },
      ]),
    ).toEqual([0, 1]);
  });

  it("not what one publisher repeats every day", () => {
    const air = "Kvalitet vazduha: najviše čestica u okolini termoelektrane";
    expect(
      group([
        { source: "dnevnik", title: air },
        { source: "dnevnik", title: air, hour: 24 },
      ]),
    ).toEqual([0, 1]);
    expect(
      group([
        { source: "dnevnik", title: air },
        { source: "portal", title: air, hour: 24 },
      ]),
    ).toEqual([0, 0]);
  });

  it("not more than 48 hours from the first article to the last", () => {
    const sources = ["dnevnik", "portal", "vesnik", "radio"];
    const hours = [0, 20, 40, 50];
    expect(
      group(sources.map((source, i) => ({ ...manuscript, source, hour: hours[i] }))),
    ).toEqual([0, 0, 0, 1]);
  });

  it("not two releases of one institution that are dated only by the day", () => {
    const releases = (dateOnly: boolean) =>
      ["malo", "veliko"].map((kind) => ({
        source: "zavod",
        title: `Indeksi prometa robe u trgovini na ${kind}, novembar 2026.`,
        dateOnly,
      }));
    expect(group(releases(true))).toEqual([0, 1]);
    // With the hours known, such a pair is one report that was published again.
    expect(group(releases(false))).toEqual([0, 0]);
  });

  it("an article keeps its story, and a new one joins it", () => {
    const [first, second] = [
      article({ ...manuscript, storyId: "rukopis" }),
      article({ ...manuscript, source: "portal", hour: 2 }),
    ];
    expect([...assignStories([...others, first, second])]).toEqual([[second.id, "rukopis"]]);
  });
});

describe("independent sources", () => {
  const TEXTS = [
    "Most je zatvoren jutros, a zaobilazni put vodi preko Sente.",
    "Stručnjaci tvrde da oštećenje nosača nije nastalo zbog mraza.",
    "Meštani traže skelu, jer deca do škole putuju sat vremena.",
  ];
  let count = 0;
  /** An article with its own text by its own publisher, unless told otherwise. */
  function by(publisher: string, overrides: Partial<ArticleOrigin> = {}): ArticleOrigin {
    count += 1;
    return {
      sourceId: publisher,
      publisher,
      ownershipGroup: null,
      originCredit: null,
      title: `Naslov broj ${count}`,
      excerpt: TEXTS[count % TEXTS.length] ?? "",
      ...overrides,
    };
  }

  it.each<[string, number, ArticleOrigin[]]>([
    ["their own texts", 2, [by("Dnevnik"), by("Portal")]],
    ["two articles of one publisher", 1, [by("Dnevnik"), by("Dnevnik")]],
    [
      "one owner",
      1,
      [by("Dnevnik", { ownershipGroup: "Kuća" }), by("Portal", { ownershipGroup: "Kuća" })],
    ],
    [
      "the same credited agency",
      1,
      [by("Dnevnik", { originCredit: "Beta" }), by("Portal", { originCredit: "Beta, N. N." })],
    ],
    [
      "an agency credited here and named in the text there",
      1,
      [
        by("Dnevnik", { originCredit: "Tanjug" }),
        by("Радио", { excerpt: "Скела креће у петак, рекао је Тањугу начелник." }),
      ],
    ],
    [
      "different agencies",
      2,
      [by("Dnevnik", { originCredit: "FoNet" }), by("Portal", { originCredit: "Beta" })],
    ],
    [
      "one publisher crediting the other",
      1,
      [by("Dnevnik"), by("Portal", { originCredit: "Dnevnik" })],
    ],
    [
      "a credit to another outlet of the same owner",
      1,
      [
        by("Danas", { ownershipGroup: "Adria News Network" }),
        by("Portal", { originCredit: "Nova" }),
      ],
    ],
    [
      "credits that name nobody",
      2,
      [
        by("Dnevnik", { originCredit: "Redakcija" }),
        by("Portal", { originCredit: "Redakcija" }),
      ],
    ],
    [
      "a province with the initials of an agency",
      2,
      [
        by("Dnevnik", { title: "Vlada AP Vojvodine obišla most" }),
        by("Portal", { title: "Novac za skelu iz budžeta AP Vojvodina" }),
      ],
    ],
    [
      "nearly the same text",
      1,
      [
        by("Dnevnik", { excerpt: "Most preko Tise zatvoren je jutros zbog pukotine." }),
        by("Portal", { excerpt: "Most preko Tise zatvoren je jutros zbog kvara." }),
      ],
    ],
    [
      "an article that goes back to both others",
      1,
      [by("Dnevnik"), by("Portal"), by("Vesnik", { originCredit: "Dnevnik i Portal" })],
    ],
  ])("%s: %i", (_, expected, given) => {
    expect(countIndependentSources(given)).toBe(expected);
    expect(countIndependentSources([...given].reverse())).toBe(expected);
  });

  it.each([
    [1, 1, "jedan izvor"],
    [2, 1, "2 izdavača, isto poreklo"],
    [2, 2, "2 nezavisna izvora"],
    [5, 5, "5 nezavisnih izvora"],
    [3, 2, "3 izdavača, 2 nezavisna izvora"],
  ])("%i publishers, %i independent: %s", (publishers, independentSources, text) => {
    expect(describeCoverage({ publishers, independentSources })).toBe(text);
  });
});

describe("the order of stories", () => {
  const now = new Date(START);
  const story = (publisher: string, hoursOld: number, independentSources = 1) => ({
    name: `${publisher} ${hoursOld}`,
    firstPublishedAt: new Date(START - hoursOld * HOUR),
    independentSources,
    lead: { publisher },
    note: null as object | null,
  });
  const order = (stories: ReturnType<typeof story>[], limit = 10) =>
    rankStories(stories, { now, limit }).map((ranked) => ranked.name);

  it("one more independent source outweighs twelve hours", () => {
    expect(order([story("A", 0), story("B", 11, 2)])).toEqual(["B 11", "A 0"]);
    expect(order([story("A", 0), story("B", 13, 2)])).toEqual(["A 0", "B 13"]);
  });

  it("a note is worth six hours", () => {
    const withNote = (hoursOld: number) => ({ ...story("B", hoursOld), note: {} });
    expect(order([story("A", 0), withNote(5)])).toEqual(["B 5", "A 0"]);
    expect(order([story("A", 0), withNote(7)])).toEqual(["A 0", "B 7"]);
  });

  it("one busy publisher does not fill the panel", () => {
    const stories = [story("A", 0), story("A", 1), story("A", 2), story("B", 5)];
    expect(order(stories)).toEqual(["A 0", "B 5", "A 1", "A 2"]);
  });

  it("a longer list starts with the same stories", () => {
    const stories = [story("A", 3), story("A", 1), story("B", 9, 3), story("C", 20, 2)];
    expect(order(stories, 2)).toEqual(order(stories).slice(0, 2));
    expect(order(stories, 0)).toEqual([]);
  });
});
