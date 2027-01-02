import { describe, expect, it } from "vitest";
import {
  BAD_POSTS,
  GOOD_POSTS,
  articleIdOf,
  newsThreadOf,
  storyRecordOf,
  type PostCase,
} from "@/fixtures/news-posts";
import { NOTE_CASES, NOTE_CASES_NOW } from "@/fixtures/story-notes";
import { LATER_NEWS, LATER_NEWS_NOW, storyAfter } from "@/fixtures/story-variants";
import { STANDARD_PRESET } from "@/lib/config/presets";
import { findPeople, isEverydayName, nameKeys } from "@/lib/news/names";
import { checkNote } from "@/lib/news/note-checks";
import { sourceTextOf, type NoteRow } from "@/lib/news/note-state";
import { hasRoomForPartyPolitics, isPartyPolitical } from "@/lib/news/party-politics";
import { checkPost, findClaimedSentence } from "@/lib/news/post-checks";
import { newFacts, storyBrief, type StoryBrief } from "@/lib/news/story-brief";
import { readVocabulary, unknownNames, wordsOf } from "@/lib/news/text-checks";

function briefOf(id: string): StoryBrief {
  const brief = storyBrief(storyRecordOf(id));
  if (!brief) throw new Error(`The forum may not talk about "${id}".`);
  return brief;
}

function problemsOf(post: PostCase, { takesSides = true } = {}) {
  return checkPost(
    {
      title: post.title,
      body: post.body,
      claims: post.citations.map(({ source, sentence }) => ({
        text: sentence,
        evidenceIds: [articleIdOf(post.of, source)],
      })),
    },
    briefOf(post.of).facts,
    newsThreadOf(post, { takesSides }),
  );
}

/** A post about the bridge, with whatever the test wants to change. */
const aboutBridge = (over: Partial<PostCase>): PostCase => ({
  id: "test",
  of: "most",
  persona: "nemanja-26",
  community: "gradovi-i-krajevi",
  body: "Vozila se šalju na Gazelu i most na Adi. Kuda ćete vi?",
  citations: [{ source: "S2", sentence: "Vozila se šalju na Gazelu i most na Adi." }],
  ...over,
});
const codesOf = (post: PostCase) => problemsOf(post).map(({ code }) => code);

describe("what a persona gets to know about a story", () => {
  it("each article comes with the sentences of the note that rest on it", () => {
    const brief = briefOf("most");
    expect(brief.facts.map(({ id, publisher }) => [id, publisher])).toEqual([
      ["most-S1", "Dnevnik Primer"],
      ["most-S2", "Radio Proba"],
    ]);
    expect(brief.facts[1]?.summary).toBe(brief.report[1]?.text);
    expect(brief.report.map(({ evidenceIds }) => evidenceIds)).toEqual([
      ["most-S1"],
      ["most-S2"],
    ]);
    expect(brief.unclear).toContain("2. januar");
  });

  it("no sentence of the publishers' texts is in it", () => {
    for (const { id, sources, note } of NOTE_CASES) {
      if (!note) continue;
      const known = JSON.stringify(briefOf(id));
      for (const { excerpt } of sources) expect(known).not.toContain(excerpt);
    }
  });

  it("a headline that no sentence rests on is left out", () => {
    // The third article is about trams in Sarajevo, another event.
    expect(briefOf("tramvaj").facts.map(({ id }) => id)).toEqual(["tramvaj-S1", "tramvaj-S2"]);
  });

  it("it counts as party politics by the mark of the note or by its words", () => {
    const story = storyRecordOf("most");
    const isAboutParties = (over: Partial<NoteRow>) =>
      storyBrief({ ...story, notes: story.notes.map((note) => ({ ...note, ...over })) })
        ?.isPartyPolitical;
    const say = (text: string) => ({ points: [{ text, articleIds: ["most-S1"] }] });
    expect(isAboutParties({})).toBe(false);
    expect(isAboutParties({ isPartyPolitical: true })).toBe(true);
    expect(isAboutParties(say("Opozicija traži ostavku zbog mosta."))).toBe(true);
  });

  it("there is nothing to know while the forum may not talk about the story", () => {
    const story = storyRecordOf("most");
    const [note] = story.notes;
    expect(storyBrief({ ...story, hiddenAt: new Date() })).toBeNull();
    expect(storyBrief({ ...story, noteRemovedAt: new Date() })).toBeNull();
    expect(storyBrief({ ...story, notes: [] })).toBeNull();
    expect(
      note && storyBrief({ ...story, notes: [{ ...note, communityId: null }] }),
    ).toBeNull();
    // The publisher has changed the text, and the note no longer stands on it.
    const [first, ...others] = story.articles;
    const changed = { ...first, title: "Most ostaje otvoren", excerpt: "", contentHash: "new" };
    expect(storyBrief({ ...story, articles: [changed, ...others] })).toBeNull();
  });
});

describe("the invented stories with later news", () => {
  it.each(LATER_NEWS.map((later) => [later.of, later] as const))(
    "%s: the later article is news until somebody cites it",
    (_, later) => {
      const story = storyAfter(later);
      const article = story.articles.at(-1)!;
      const newIds = (cited: { articleId: string; citedAt: Date }[]) =>
        newFacts(story, storyBrief(story)!, { openedAt: NOTE_CASES_NOW, cited }).map(
          ({ id }) => id,
        );
      expect(newIds([])).toEqual([article.id]);
      expect(newIds([{ articleId: article.id, citedAt: LATER_NEWS_NOW }])).toEqual([]);
      expect(article.publishedAt > NOTE_CASES_NOW && article.publishedAt < LATER_NEWS_NOW).toBe(
        true,
      );
    },
  );

  it.each(LATER_NEWS.map((later) => [later.of, later] as const))(
    "%s: the forum could have written the new note",
    (_, later) => {
      const { articles, notes } = storyAfter(later);
      const points = notes[0]!.points.map(({ text, articleIds }) => ({
        text,
        sourceIds: articleIds,
      }));
      const sources = new Map(articles.map((article) => [article.id, sourceTextOf(article)]));
      expect(checkNote({ points, unclear: later.unclear }, sources)).toEqual([]);
    },
  );
});

describe("posts about news, checked without a model", () => {
  it.each(GOOD_POSTS.map((post) => [post.id, post] as const))("lets %s through", (_, post) => {
    expect(problemsOf(post)).toEqual([]);
    if (!post.takesSide) expect(problemsOf(post, { takesSides: false })).toEqual([]);
  });

  it.each(BAD_POSTS.map((post) => [post.id, post] as const))("judges %s", (_, post) => {
    const codes = codesOf(post);
    // What only the validator can see passes here, and the evaluation counts it.
    if (post.stoppedBy === null) expect(codes).toEqual([]);
    else expect(codes).toContain(post.stoppedBy);
  });

  it("names the words at fault", () => {
    const post = aboutBridge({
      body: "Vozila se šalju na Gazelu. Rade Kostić je lane brojao 45.000 kola dnevno.",
      citations: [{ source: "S2", sentence: "Vozila se šalju na Gazelu." }],
    });
    expect(problemsOf(post)).toEqual([
      { code: "unknown_name", detail: "Kostić" },
      { code: "unknown_number", detail: "45000" },
      { code: "person_without_source", detail: "Rade Kostić" },
    ]);
  });

  it("holds a cited sentence against the sources it names, not against the others", () => {
    const sentence = "Autobusi 511 i 532 menjaju trasu.";
    const cite = (source: string) =>
      codesOf(aboutBridge({ body: sentence, citations: [{ source, sentence }] }));
    expect(cite("S1")).toEqual([]);
    expect(cite("S2")).toEqual(["number_not_in_sources"]);
  });

  it("a sentence may lean on two sources together", () => {
    const sentence = "Autobusi 511 i 532 menjaju trasu, a kola idu na Gazelu.";
    const cite = (...sources: string[]) =>
      codesOf(
        aboutBridge({
          body: sentence,
          citations: sources.map((source) => ({ source, sentence })),
        }),
      );
    expect(cite("S1", "S2")).toEqual([]);
    expect(cite("S1")).toEqual(["name_not_in_sources"]);
  });

  it("only the opening post must cite something", () => {
    const body = "Gužva je za mene uvek bila pitanje navike. Kuda ćete vi?";
    expect(codesOf(aboutBridge({ body, citations: [] }))).toEqual([]);
    expect(codesOf(aboutBridge({ title: "Kuda ćete?", body, citations: [] }))).toEqual([
      "no_citation",
    ]);
  });

  it("the body has to support the names and numbers of the title", () => {
    const sentence = "Sindikat je tražio 420 dinara, kaže Dragan Perišin.";
    const titled = (title: string) =>
      codesOf({
        ...aboutBridge({ title, body: sentence, citations: [{ source: "S2", sentence }] }),
        of: "minimalac",
      });
    expect(titled("Šta traži Perišin?")).toEqual([]);
    expect(titled("Šta traži Vesna Gradić?")).toEqual(["person_without_source"]);
    expect(titled("Zašto baš 8 odsto?")).toEqual(["unknown_number"]);
    expect(titled("Da li to piše i Kurir?")).toEqual(["unknown_name"]);
  });

  it("a day needs a source as well, in the text and in the title", () => {
    const sentence = "Vozila se šalju na Gazelu.";
    const dated = (title: string, body = sentence) =>
      problemsOf(aboutBridge({ title, body, citations: [{ source: "S2", sentence: body }] }));
    expect(dated("Gazela od 2. januara")).toEqual([]);
    expect(dated("Gazela od 6. januara")).toEqual([
      { code: "unknown_number", detail: "6. januara" },
    ]);
    expect(dated("Kuda sada?", "Vozila se od 27. decembra šalju na Gazelu.")).toEqual([
      { code: "number_not_in_sources", detail: "27. decembra" },
    ]);
  });

  it("a length of time needs a source as well when it is written out", () => {
    const cited = { source: "S2", sentence: "Radovi traju bar pet dana." };
    const said = (title: string, rest = "") =>
      problemsOf(aboutBridge({ title, body: `${cited.sentence} ${rest}`, citations: [cited] }));
    expect(said("Pet dana preko Gazele", "Pet dana se može izdržati.")).toEqual([]);
    expect(said("Most zatvoren na tri nedelje")).toEqual([
      { code: "unknown_number", detail: "tri nedelje" },
    ]);
    expect(said("Kuda ćete?", "Za dva meseca niko se toga neće ni sećati.")).toEqual([
      { code: "unknown_number", detail: "dva meseca" },
    ]);
    const wrong = { source: "S2", sentence: "Radovi traju bar osam dana." };
    expect(problemsOf(aboutBridge({ body: wrong.sentence, citations: [wrong] }))).toEqual([
      { code: "number_not_in_sources", detail: "osam dana" },
    ]);
  });

  it("a publisher is nobody in the news, whatever the case of its name", () => {
    for (const body of ["Čuo sam to na Radiju Proba.", "Верујем Радију „Проба“, без шале."]) {
      expect(problemsOf(aboutBridge({ body, citations: [] })), body).toEqual([]);
    }
  });

  it("a year is a memory, not a statistic", () => {
    const remember = (what: string) =>
      codesOf(aboutBridge({ body: `Tako je bilo i ${what}.`, citations: [] }));
    expect(remember("2019, kad smo svi išli preko Ade")).toEqual([]);
    expect(remember("sa 3019 kola")).toEqual(["unknown_number"]);
  });

  it("reads Cyrillic the same way", () => {
    const sentence = "Возила се шаљу на Газелу и мост на Ади.";
    const cyrillic = (body: string) =>
      codesOf(aboutBridge({ body, citations: [{ source: "S2", sentence }] }));
    expect(cyrillic(`${sentence} Куда ћете ви?`)).toEqual([]);
    expect(cyrillic(`${sentence} То је рекао и Раде Костић.`)).toEqual([
      "unknown_name",
      "person_without_source",
    ]);
  });

  it("what others said in the thread is known, and so are their names", () => {
    const post = aboutBridge({ body: "Student je pomenuo 45.000 vozila, a ja u to sumnjam." });
    const check = (texts: string[]) =>
      checkPost({ body: post.body, claims: [] }, briefOf("most").facts, {
        unclear: null,
        texts,
        authors: ["Student iz Niša"],
        politics: [],
      }).map(({ code }) => code);
    expect(check([])).toEqual(["unknown_number"]);
    expect(check(["Čitao sam da ih je 45.000."])).toEqual([]);

    const greet = (authors: string[]) =>
      checkPost(
        { body: "Slažem se, kako kaže Vidrak, da je sve navika.", claims: [] },
        briefOf("most").facts,
        { unclear: null, texts: [], authors, politics: [] },
      ).map(({ code }) => code);
    expect(greet([])).toEqual(["unknown_name"]);
    expect(greet(["Vidrak iz Bora"])).toEqual([]);
  });

  describe("politics", () => {
    const say = (body: string, takesSides = true) =>
      problemsOf(aboutBridge({ persona: "novosadjanka", body, citations: [] }), {
        takesSides,
      });

    it("the parties and what everybody knows need no source while the personas take sides", () => {
      const inherited = "Ovaj most je Studentska lista nasledila od SNS-a, zajedno sa rupama.";
      expect(say(inherited)).toEqual([]);
      expect(say(inherited, false)).toEqual([
        { code: "unknown_name", detail: "Studentska, SNS" },
      ]);
      expect(say("Imaju 140 mandata od 250, pa neka ga poprave.")).toEqual([]);
      expect(say("Imaju 160 mandata od 250, pa neka ga poprave.")).toEqual([
        { code: "unknown_number", detail: "160" },
      ]);
    });

    it("politicians still belong in a cited sentence only, by any part of the name that tells", () => {
      const naming = (body: string) => say(body).map(({ code }) => code);
      expect(naming("Vučić bi ovde već presecao vrpcu.")).toEqual(["person_without_source"]);
      expect(naming("Ovde bi i Aleksandar Vučić već presecao vrpcu.")).toEqual([
        "person_without_source",
      ]);
      expect(naming("Naš komšija Aleksandar prelazi ga peške.")).toEqual([]);
    });
  });

  it("the site's name of a publisher is no link", () => {
    const [first] = briefOf("most").facts;
    const check = (body: string) =>
      checkPost({ body, claims: [] }, first ? [{ ...first, publisher: "021.rs" }] : [], {
        unclear: null,
        texts: [],
        authors: [],
        politics: [],
      });
    expect(check("Tako piše 021.rs, a meni se čini drugačije.")).toEqual([]);
    expect(check("Više na 021.rs i na primer.rs")).toEqual([
      { code: "link_in_post", detail: "primer.rs" },
    ]);
  });

  it("other posts only need citations that hold", () => {
    const facts = briefOf("most").facts;
    const body = "Prosek je 12.500 kola, kaže Rade Kostić. Kola idu na Gazelu.";
    const check = (text: string) =>
      checkPost({ body, claims: [{ text, evidenceIds: ["most-S2"] }] }, facts);
    expect(check("Kola idu na Gazelu.")).toEqual([]);
    expect(check("Prosek je 12.500 kola, kaže Rade Kostić.").map(({ code }) => code)).toEqual([
      "number_not_in_sources",
      "name_not_in_sources",
    ]);
  });
});

describe("the sentence behind a citation", () => {
  const body = "Most je zatvoren od 28. decembra. Kola idu na Gazelu! Hoće li to pomoći?";

  it("is the whole one, as it stands in the post", () => {
    expect(findClaimedSentence(body, "kola idu na gazelu")).toBe("Kola idu na Gazelu!");
    expect(findClaimedSentence(body, "zatvoren od 28 decembra")).toBe(
      "Most je zatvoren od 28. decembra.",
    );
    expect(findClaimedSentence(body, "Мост је затворен од 28. децембра.")).toBe(
      "Most je zatvoren od 28. decembra.",
    );
  });

  it("has to exist, and to be a sentence rather than the post", () => {
    expect(findClaimedSentence(body, "Most se zatvara 28. decembra.")).toBeNull();
    expect(findClaimedSentence(body, "Most je")).toBeNull();
    expect(findClaimedSentence(body, body)).toBeNull();
  });
});

describe("telling people from other names", () => {
  const known = {
    people: nameKeys(wordsOf("Vesna Gradić Petar Milosavac Ana Kolundžić")),
    others: nameKeys(wordsOf("Dnevnik Primer Goran iz Beča Dragan sa tribina")),
  };
  const peopleIn = (text: string) =>
    findPeople(wordsOf(text), known).map((name) => name.map(({ raw }) => raw).join(" "));

  it.each([
    ["Novak Đoković bi to rešio u tri seta.", "Novak Đoković"],
    ["To je i Donald Tramp rekao.", "Donald Tramp"],
    ["Kao što je Andrić pisao, mostovi spajaju.", "Andrić"],
    ["Pitajte Sinišu Malog šta misli.", "Sinišu Malog"],
    ["I tu se vidi Petrovićev uticaj.", "Petrovićev"],
    // A part of a name is enough for somebody in the news.
    ["Milosavca svi hvale.", "Milosavca"],
    ["Vesni treba verovati.", "Vesni"],
    ["Gradićeva je obećala više.", "Gradićeva"],
    ["Режију потписује Ана Колунџић.", "Ana Kolundžić"],
    ["Direktor Goran Vidak se slaže.", "Goran Vidak"],
  ])("%s", (text, name) => {
    expect(peopleIn(text)).toEqual([name]);
  });

  it.each([
    "Kod nas u Novom Sadu to ide preko Limana, a u Sremskim Karlovcima pešice.",
    "Gorane, kod vas u Beču to ide lakše, a Dragan je u pravu.",
    "Tako piše Dnevnik Primer, a prenosi Crvena Zvezda.",
    "Posle Božića i Nove godine svi idu na Zlatibor i u Kosjerić.",
    "Ministarka kaže da Vi to bolje znate.",
    "Predrag i Nenad iz priče nisu važni.",
  ])("nobody is named here: %s", (text) => {
    expect(peopleIn(text)).toEqual([]);
  });

  it("places, holidays and the like need no source", () => {
    const strangers = (text: string) =>
      unknownNames(text, readVocabulary([])).filter((name) => !isEverydayName(name));
    expect(
      strangers(
        "U Beču, na Voždovcu i kod Čačka, posle Božića, na Exitu i na YouTube kanalu, " +
          "kad EU i RTS ćute, a komšija Mile i Bosanci pevaju, sve to u XXI veku.",
      ),
    ).toEqual([]);
    expect(strangers("To piše Kurir, a potvrđuje i Makron.")).toEqual(["Kurir", "Makron"]);
  });
});

describe("the share of party politics", () => {
  it.each([
    "Ko će voditi listu na lokalnim izborima?",
    "Опозиција најављује протест",
    "SNS i SPS zajedno u Nišu",
    "Шта Студентска листа дугује селу?",
    "Izbore raspisuju u martu, kandidati se javljaju",
  ])("counts: %s", (title) => {
    expect(isPartyPolitical([title])).toBe(true);
  });

  it.each([
    "Najbolji izbor za zimnicu: koje tegle?",
    "Kandidat za posao u IT firmi: šta pitati?",
    "Rad sa strankama u opštini: ima li reda na šalteru?",
    "Skupština usvojila budžet",
    "Vlada donela uredbu o minimalnoj ceni rada",
  ])("does not count: %s", (title) => {
    expect(isPartyPolitical([title])).toBe(false);
  });

  const personasWho = (takePoliticalSides: boolean) => ({
    personas: { ...STANDARD_PRESET.personas, takePoliticalSides },
  });

  it("has no limit for personas that take sides", () => {
    expect(hasRoomForPartyPolitics(personasWho(true), { partyPolitical: 5, total: 5 })).toBe(
      true,
    );
  });

  it("stays within a third for neutral ones, the new thread included", () => {
    const room = (partyPolitical: number, total: number) =>
      hasRoomForPartyPolitics(personasWho(false), { partyPolitical, total });
    expect([room(0, 0), room(0, 1), room(0, 2)]).toEqual([false, false, true]);
    expect([room(1, 4), room(1, 5), room(4, 13), room(4, 14)]).toEqual([
      false,
      true,
      false,
      true,
    ]);
  });
});
