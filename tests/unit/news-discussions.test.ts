import { describe, expect, it } from "vitest";
import { storyRecordOf } from "@/fixtures/news-posts";
import { NOTE_CASES, NOTE_CASES_NOW } from "@/fixtures/story-notes";
import { STANDARD_PRESET } from "@/lib/config/presets";
import { presentFacts, translateCitations } from "@/lib/context/facts";
import { keptCitations } from "@/lib/domain/compose-post";
import type { Discussion } from "@/lib/domain/discussions";
import { runFreeChecks } from "@/lib/gates/publication-gate";
import type { NoteRow, StoryRecord } from "@/lib/news/note-state";
import { readClaims } from "@/lib/news/post-checks";
import { newFacts, storyBrief, type CitedArticle } from "@/lib/news/story-brief";
import { MockGenerationProvider } from "@/lib/providers/mock/generator";
import type { GenerationRequest } from "@/lib/providers/types";

function briefOf(story: StoryRecord) {
  const brief = storyBrief(story);
  if (!brief) throw new Error(`The forum may not talk about "${story.id}".`);
  return brief;
}

const discussionOf = (id: string, newArticleIds: string[] = []): Discussion => {
  const brief = briefOf(storyRecordOf(id));
  return {
    brief,
    thread: { unclear: brief.unclear, texts: [], authors: ["Goran iz Beča"], politics: [] },
    newArticleIds: new Set(newArticleIds),
  };
};

const HOUR = 3_600_000;
const hoursLater = (hours: number) => new Date(NOTE_CASES_NOW.getTime() + hours * HOUR);

describe("what is new since a discussion began", () => {
  const S1 = "most-S1";
  const S2 = "most-S2";
  const bridge = storyRecordOf("most");
  const [present] = bridge.notes;
  if (!present) throw new Error("The bridge has no note.");
  const [first, second] = present.points;
  if (!first || !second) throw new Error("The note about the bridge has two sentences.");
  const openedAt = hoursLater(1);

  /** The report as it was when the thread was opened, and as it is now. */
  const news = (
    before: Partial<NoteRow>,
    now: Partial<NoteRow> | null,
    cited: CitedArticle[] = [],
  ) => {
    const notes = [{ ...present, ...before }];
    if (now) notes.unshift({ ...present, id: "later", createdAt: hoursLater(3), ...now });
    const story = { ...bridge, notes };
    return newFacts(story, briefOf(story), { openedAt, cited }).map(({ id }) => id);
  };

  it("nothing, while the report is the one it began with", () => {
    expect(news({}, null)).toEqual([]);
  });

  it("an article the report did not rest on then", () => {
    expect(news({ points: [first] }, {})).toEqual([S2]);
  });

  it("a name or a number the report did not have, but not another wording", () => {
    const say = (text: string) => ({ points: [{ ...first, text }, second] });
    expect(
      news({}, say("Zbog zamene dilatacija most kod Ostružnice zatvara se u 22 časa.")),
    ).toEqual([]);
    expect(news({}, say("Most kod Ostružnice zatvara se tek 30. decembra."))).toEqual([S1]);
    expect(news({}, say("Most kod Ostružnice i Pupinov most zatvaraju se u 22 časa."))).toEqual(
      [S1],
    );
  });

  it("until somebody cites it", () => {
    const at = (hours: number) => [{ articleId: S2, citedAt: hoursLater(hours) }];
    const before = { points: [first] };
    expect(news(before, {}, at(4))).toEqual([]);
    // Two hours ago the report said something else.
    expect(news(before, {}, at(2))).toEqual([S2]);
    expect(news(before, {}, [{ articleId: S1, citedAt: hoursLater(4) }])).toEqual([S2]);
  });

  it("not again when the next report repeats it", () => {
    const later = (points: NoteRow["points"]) => ({
      ...bridge,
      notes: [
        { ...present, id: "latest", points, createdAt: hoursLater(5) },
        { ...present, id: "later", createdAt: hoursLater(3) },
        { ...present, points: [first] },
      ],
    });
    const newAfter = (points: NoteRow["points"]) => {
      const story = later(points);
      const cited = [{ articleId: S2, citedAt: hoursLater(4) }];
      return newFacts(story, briefOf(story), { openedAt, cited }).map(({ id }) => id);
    };
    expect(newAfter([first, second])).toEqual([]);
    expect(newAfter([first, { ...second, text: "Autobusi idu preko Ade." }])).toEqual([]);
    expect(
      newAfter([first, { ...second, text: `${second.text} Važi do 17. januara.` }]),
    ).toEqual([S2]);
  });

  it("not when another publisher brings what the thread has heard", () => {
    const bothSay = (point: typeof first) => ({ ...point, articleIds: [S1, S2] });
    // It began with this sentence.
    expect(news({ points: [first] }, { points: [bothSay(first)] })).toEqual([]);
    // Somebody has told it from the other article.
    const twoNew = { points: [first, bothSay(second)] };
    const early = { points: [{ ...first, articleIds: ["elsewhere"] }] };
    expect(news(early, twoNew)).toEqual([S1, S2]);
    const told = (articleId: string) => [{ articleId, citedAt: hoursLater(4) }];
    expect(news(early, twoNew, told(S1))).toEqual([]);
    expect(news(early, twoNew, told(S2))).toEqual([]);
  });

  it("a draft that was refused was never the report", () => {
    const refused = { ...present, id: "refused", status: "rejected" as const };
    const story = { ...bridge, notes: [{ ...present, createdAt: hoursLater(3) }, refused] };
    expect(
      newFacts(story, briefOf(story), { openedAt, cited: [] }).map(({ id }) => id),
    ).toEqual([S1, S2]);
  });
});

describe("a story as the writer gets it", () => {
  it("names the articles briefly and marks what is new", () => {
    const { names, facts, story } = presentFacts([], discussionOf("most", ["most-S2"]));
    expect(facts).toBeUndefined();
    expect([...names]).toEqual([
      ["S1", "most-S1"],
      ["S2", "most-S2"],
    ]);
    expect(story?.headlines).toMatchObject([
      { id: "S1", publisher: "Dnevnik Primer", isNew: false },
      { id: "S2", publisher: "Radio Proba", isNew: true },
    ]);
    expect(story?.report.map(({ evidenceIds }) => evidenceIds)).toEqual([["S1"], ["S2"]]);
  });

  it("citations find the way back, and an invented source keeps its name", () => {
    const { names } = presentFacts([], discussionOf("most"));
    const cite = (source: string) => translateCitations([{ source, sentence: "x" }], names);
    expect(cite("S2")).toEqual([{ source: "most-S2", sentence: "x" }]);
    expect(cite("S7")).toEqual([{ source: "S7", sentence: "x" }]);
  });

  it("sentences with several sources become one claim each", () => {
    const body = "Most je zatvoren. Kola idu na Gazelu i na Adu. Šta sada?";
    const cite = (source: string, sentence: string) => ({ source, sentence });
    expect(
      readClaims(body, [
        cite("a", "Kola idu na Gazelu i na Adu."),
        cite("b", "kola idu na gazelu"),
        cite("a", "Kola idu na Gazelu i na Adu."),
        cite("c", "Toga u tekstu nema."),
      ]),
    ).toEqual([
      { text: "Kola idu na Gazelu i na Adu.", evidenceIds: ["a", "b"] },
      { text: "Toga u tekstu nema.", evidenceIds: ["c"] },
    ]);
  });

  it("what a revision leaves as it was keeps its sources, unless it names others", () => {
    const cite = (source: string, sentence: string) => ({ source, sentence });
    const revised = {
      body: "Most je zatvoren zbog pukotine. Kola idu na Gazelu i na Adu. Popravka je počela.",
      citations: [cite("d", "kola idu na gazelu i na adu")],
    };
    expect(
      keptCitations(revised, [
        cite("a", "Most je zatvoren zbog pukotine."),
        cite("b", "Most je zatvoren zbog pukotine."),
        cite("b", "Kola idu na Gazelu i na Adu."),
        cite("c", "Popravka traje 14 dana."),
      ]),
    ).toEqual([
      cite("a", "Most je zatvoren zbog pukotine."),
      cite("b", "Most je zatvoren zbog pukotine."),
    ]);
  });
});

describe("the summary of a discussion about news", () => {
  it("cites as a whole, and only then may it name the people of the report", () => {
    const discussion = discussionOf("minimalac");
    const codesOf = (body: string, claimedEvidenceIds: string[]) =>
      runFreeChecks(
        {
          kind: "summary",
          body,
          context: { communitySlug: "v", communityName: "V", inheritsTopic: true },
          evidence: discussion.brief.facts,
          claimedEvidenceIds,
          news: discussion.thread,
          seed: "summary",
        },
        STANDARD_PRESET,
      ).codes;
    const named = "Jedni veruju računici koju iznosi Dragan Perišin, drugi čekaju prvu platu.";
    expect(codesOf(named, ["minimalac-S2"])).toEqual([]);
    expect(codesOf(named, [])).toEqual(["person_without_source"]);
    const invented = "Jedni veruju Radetu Kostiću, drugi čekaju prvu platu.";
    expect(codesOf(invented, ["minimalac-S2"])).toEqual(["unknown_name"]);
  });
});

/**
 * The mock never gets real news, but the tests of the services rely on its
 * posts: they have to pass the same checks as anybody's.
 */
describe("the mock writer on a story", () => {
  const KINDS = [
    ["thread", "thread"],
    ["reply", "comment"],
    ["revision", "revision_comment"],
  ] as const;
  const stories = NOTE_CASES.flatMap(({ id, note }) => (note ? [id] : []));

  const write = async (
    discussion: Discussion,
    purpose: GenerationRequest["purpose"],
    scriptPreference: "Latin" | "Cyrillic",
  ) => {
    const { names, ...offered } = presentFacts([], discussion);
    const post = await new MockGenerationProvider().generate({
      purpose,
      persona: {
        id: "goran-bec",
        slug: "goran-bec",
        displayName: "Goran iz Beča",
        style: "Smiren.",
        scriptPreference,
        vocabularyNotes: "",
        interests: ["dijaspora"],
      },
      intent: purpose === "thread" ? "introduce_topic" : "add_context",
      context: {
        community: { slug: "vesti-i-drustvo", name: "Vesti i društvo", description: "" },
        parentChain: [{ author: "Student iz Niša", body: "To je rekao i Novak Đoković." }],
        ...offered,
      },
      now: NOTE_CASES_NOW.toISOString(),
      seed: `${discussion.brief.storyId}:${purpose}`,
      maxOutputTokens: 1000,
      maxBodyCharacters: 6000,
    });
    return { post, claims: readClaims(post.body, translateCitations(post.citations, names)) };
  };

  it.each(stories)("%s: posts of every kind and in both scripts pass", async (id) => {
    const discussion = discussionOf(id);
    for (const [purpose, kind] of KINDS) {
      for (const script of ["Latin", "Cyrillic"] as const) {
        const { post, claims } = await write(discussion, purpose, script);
        const { problems } = runFreeChecks(
          {
            kind,
            title: post.title,
            body: post.body,
            context: { communitySlug: "v", communityName: "V", inheritsTopic: true },
            evidence: discussion.brief.facts,
            claimedEvidenceIds: claims.flatMap(({ evidenceIds }) => evidenceIds),
            claims,
            news: discussion.thread,
            seed: id,
          },
          STANDARD_PRESET,
        );
        expect(problems, `${purpose}, ${script}`).toEqual([]);
        expect(claims, `${purpose}, ${script}`).not.toEqual([]);
      }
    }
  });

  it("takes up what nobody has mentioned", async () => {
    for (const id of ["most-S1", "most-S2"]) {
      const { claims } = await write(discussionOf("most", [id]), "reply", "Latin");
      expect(claims.map(({ evidenceIds }) => evidenceIds)).toEqual([[id]]);
    }
  });
});
