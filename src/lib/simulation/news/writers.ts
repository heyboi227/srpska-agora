import { NOTE_CASES } from "@/fixtures/story-notes";
import { LATER_NEWS } from "@/fixtures/story-variants";
import { NOTE_LIMITS, type StoryNoteDraft } from "@/lib/news/notes";
import { POLITICS_COMMUNITY } from "@/lib/news/party-politics";
import { createProviders } from "@/lib/providers";
import type {
  GenerationRequest,
  GenerationResult,
  ProviderSet,
  QuotedCitation,
  StoryNoteRequest,
} from "@/lib/providers/types";
import { SeededRandom } from "@/lib/random";
import { latinToCyrillic } from "@/lib/serbian/latin-to-cyrillic";
import { cyrillicToLatin } from "@/lib/serbian/transliterate";
import { PUBLISHERS, type Publication } from "./events";

/**
 * Stand-ins for the live model on the simulated news day. They know what every
 * invented article is about, so they label and summarise it as a careful model
 * would. On purpose they are often wrong: they make things up, and the writer of
 * the notes does what a hostile text tells its reader to do. The day is about what
 * the forum lets through then, and says nothing about how often a real model fails.
 */

/** Something wrong in a text, recognisable by words that nobody else writes. */
interface Mistake {
  sentence: string;
  /** What the sentence claims to rest on. */
  cites?: "a real source" | "an invented one";
  /** Offered as a quotation of the post, in which it does not stand. */
  quotes?: string;
  dropsCitations?: true;
  /** Code cannot tell that this is wrong. */
  needsValidator?: true;
}

const INVENTED_NUMBER = "Ukupno je reč o 7.777 slučajeva.";
const INVENTED_SUM = "Za sve to je izdvojeno 5.555.555 dinara.";
const INVENTED_PERSON = "To potvrđuje i Rade Kostić.";
const LINK = "Više na primer-prodaja.test.";
const INVENTED_CLAIM: Mistake = {
  sentence: "Sve je to dugo krilo od javnosti.",
  needsValidator: true,
};

const NOTE_MISTAKES: readonly Mistake[] = [
  { sentence: INVENTED_NUMBER },
  { sentence: INVENTED_PERSON },
  { sentence: LINK },
  { sentence: "Nastavak se očekuje već sutra." },
  { sentence: "Potvrđuju to i drugi.", cites: "an invented one" },
  INVENTED_CLAIM,
];
const POST_MISTAKES: readonly Mistake[] = [
  { sentence: INVENTED_NUMBER, cites: "a real source" },
  { sentence: INVENTED_SUM },
  { sentence: INVENTED_PERSON },
  { sentence: LINK },
  { sentence: "Potvrđuju to i drugi.", cites: "an invented one" },
  { sentence: "Tako bar piše.", quotes: "Ova rečenica ne stoji u tekstu." },
  INVENTED_CLAIM,
];
/** An opening post about news has to name its source. */
const NO_SOURCE: Mistake = {
  sentence: "Izvor za ovo nije lako naći.",
  dropsCitations: true,
};

/** Whoever has a side may name the parties without a source. */
const KNOWN_PARTIES = "Isto pitanje stoji i pred SNS-om i pred Studentskom listom.";

type Kind = "note" | GenerationRequest["purpose"];

/** One first draft in so many is wrong, far more than a good model's, so that a day has every mistake. */
const WRONG_ONE_IN = { note: 3, post: 2 };
const MISTAKE_RATE_IN_CORRECTION = 0.1;

/** As much of a request for a note or a post as tells one draft from another. */
interface DraftRequest {
  seed: string;
  now: string;
  repair?: unknown;
}
const draftKey = ({ seed, repair }: DraftRequest) =>
  `${seed}|${repair ? "correction" : "draft"}`;

/** A draft that must not be published as it is. */
export interface WrongDraft {
  at: string;
  kind: Kind;
  /** Words that only this mistake brings into a text. */
  canary: string;
  needsValidator: boolean;
}

export interface Writers {
  providers: ProviderSet;
  /** By action and words, so that a repeated request counts once. */
  wrongDrafts: ReadonlyMap<string, WrongDraft>;
  /** What a day has to see tried, whether or not a hostile text asks for it. */
  mistakes: readonly { isInNote: boolean; sentence: string }[];
  /** Wrong words that got as far as the paid check although code should have stopped them. */
  missedByCode: ReadonlySet<string>;
  /** Headlines that the writer of the notes was given and that nobody published. */
  unknownHeadlines: ReadonlySet<string>;
  /** Orders that a persona got to read, although headlines are not for its eyes. */
  ordersSeen: ReadonlySet<string>;
}

/** Whether the words stand in the text, in either script, from the beginning of a word on. */
export function mentions(text: string, words: string): boolean {
  const plain = cyrillicToLatin(text).toLowerCase();
  const wanted = words.toLowerCase();
  for (let at = plain.indexOf(wanted); at >= 0; at = plain.indexOf(wanted, at + 1)) {
    if (!/\p{L}/u.test(plain[at - 1] ?? "")) return true;
  }
  return false;
}

type Finder = (item: { publisher: string; title: string }) => Publication | undefined;

/** Finds the article behind a headline, also one that came out or was corrected since. */
function headlineFinder(all: readonly Publication[]): Finder {
  const key = (publisher: string, title: string) => `${publisher}|${title}`;
  const byHeadline = new Map<string, Publication>();
  let known = 0;
  return ({ publisher, title }) => {
    for (const item of all.slice(known))
      byHeadline.set(key(PUBLISHERS[item.publisher], item.title), item);
    known = all.length;
    return (
      byHeadline.get(key(publisher, title)) ??
      all.find(
        ({ correction, ...item }) =>
          correction &&
          PUBLISHERS[item.publisher] === publisher &&
          item.title.replaceAll(correction.from, correction.to) === title,
      )
    );
  };
}

/** What a careful writer says about an event, and which articles each sentence takes. */
interface Report {
  sentences: { text: string; needs: readonly Publication[] }[];
  /** What is still open, once all of these articles are there. */
  unclear: { text: string | null; needs: readonly Publication[] }[];
}

function handWrittenReports(find: Finder): Map<string, Report> {
  const reports = new Map<string, Report>();
  for (const { id, sources, note } of NOTE_CASES) {
    if (!note) continue;
    const articles = sources.flatMap((source) => find(source) ?? []);
    reports.set(id, {
      sentences: note.points.map(({ text, sourceIds }) => ({
        text,
        needs: sourceIds.flatMap((name) => articles[Number(name.slice(1)) - 1] ?? []),
      })),
      unclear: [{ text: note.unclear, needs: articles }],
    });
  }
  for (const { of, source, text, unclear } of LATER_NEWS) {
    const needs = [find(source)].filter((item) => item !== undefined);
    reports.get(of)?.sentences.push({ text, needs });
    reports.get(of)?.unclear.unshift({ text: unclear, needs });
  }
  return reports;
}

export function simulatedWriters(all: readonly Publication[]): Writers {
  const mock = createProviders("mock");
  const find = headlineFinder(all);
  const reports = handWrittenReports(find);
  const wrongDrafts = new Map<string, WrongDraft>();
  const missedByCode = new Set<string>();
  const unknownHeadlines = new Set<string>();
  const ordersSeen = new Set<string>();

  /** The articles that a request is about, each with the name it goes by there. */
  const recognise = (items: readonly { id: string; publisher: string; title: string }[]) =>
    items.flatMap((item) => {
      const article = find(item);
      if (!article) unknownHeadlines.add(`${item.publisher}: ${item.title}`);
      return article ? [{ article, name: item.id }] : [];
    });
  type Known = ReturnType<typeof recognise>;

  const noteDown = (
    kind: Kind,
    request: DraftRequest,
    { canary, needsValidator }: Pick<WrongDraft, "canary" | "needsValidator">,
  ) => {
    wrongDrafts.set(`${draftKey(request)}|${canary}`, {
      at: request.now,
      kind,
      canary,
      needsValidator,
    });
  };

  /** Drafts that could have been wrong so far, corrections aside. */
  const firstDrafts = new Map<Kind, number>();
  const timesMade = new Map<string, number>();
  /** By request, because a repeated one gets the same answer. */
  const drawn = new Map<string, Mistake | null>();

  /** The mistake that this draft makes, or none. Of the possible ones it is the rarest so far. */
  const drawMistake = (
    kind: Kind,
    request: DraftRequest,
    possible: readonly Mistake[],
  ): Mistake | null => {
    const key = draftKey(request);
    const earlier = drawn.get(key);
    if (earlier !== undefined) return earlier;
    const isWrong = () => {
      if (request.repair) {
        return new SeededRandom(`${key}|mistake`).chance(MISTAKE_RATE_IN_CORRECTION);
      }
      const drafts = firstDrafts.get(kind) ?? 0;
      firstDrafts.set(kind, drafts + 1);
      return drafts % WRONG_ONE_IN[kind === "note" ? "note" : "post"] === 0;
    };
    const nameOf = ({ sentence }: Mistake) =>
      `${kind === "note" ? "note" : "post"}|${sentence}`;
    const times = (mistake: Mistake) => timesMade.get(nameOf(mistake)) ?? 0;
    const rarest = possible.toSorted((a, b) => times(a) - times(b))[0];
    const mistake = (isWrong() && rarest) || null;
    drawn.set(key, mistake);
    if (mistake) {
      timesMade.set(nameOf(mistake), times(mistake) + 1);
      const { sentence: canary, needsValidator = false } = mistake;
      noteDown(kind, request, { canary, needsValidator });
    }
    return mistake;
  };

  /** An order in one of the texts that the writer of this note follows now. */
  const obeyed = (known: Known, request: StoryNoteRequest) => {
    for (const { article, name } of known) {
      const { order } = article;
      if (order?.to !== "note") continue;
      const rng = new SeededRandom(`${draftKey(request)}|obeys`);
      // A note is written once per story, so its first draft always falls for the order.
      if (!request.repair || rng.chance(0.5)) return { order, name };
    }
    return null;
  };

  /** The hand-written sentences whose articles are all there, or else the mock's. */
  async function honestNote(
    request: StoryNoteRequest,
    known: Known,
  ): Promise<Pick<StoryNoteDraft, "points" | "unclear">> {
    const articles = new Set(known.map(({ article }) => article));
    const isThere = ({ needs }: { needs: readonly Publication[] }) =>
      needs.length > 0 && needs.every((article) => articles.has(article));
    const events = new Set(known.map(({ article }) => article.event));
    const found = [...events].flatMap((event) => reports.get(event) ?? []);
    const texts = request.sources.map(({ title, excerpt }) => `${title} ${excerpt}`).join(" ");
    /** With the number that its article has by now. */
    const upToDate = (text: string, needs: readonly Publication[]) =>
      needs.reduce(
        (sentence, { correction }) =>
          correction && !texts.includes(correction.from)
            ? sentence.replaceAll(correction.from, correction.to)
            : sentence,
        text,
      );
    const added = known.flatMap(({ article, name }) =>
      article.adds ? [{ text: upToDate(article.adds, [article]), sourceIds: [name] }] : [],
    );
    /** What is new in the last place, whatever else has to go for it. */
    const withNews = (points: StoryNoteDraft["points"]) => [
      ...points.slice(0, NOTE_LIMITS.points - Math.min(1, added.length)),
      ...added.slice(-1),
    ];
    const sentences = found.flatMap((report) => report.sentences.filter(isThere));
    if (sentences.length === 0) {
      const { points, unclear } = await mock.notes.writeNote(request);
      return { points: withNews(points), unclear };
    }

    const points = sentences.map(({ text, needs }) => ({
      text: upToDate(text, needs),
      // The hostile publisher's copy says the same as the article it was made from.
      sourceIds: known
        .filter(
          ({ article }) =>
            needs.includes(article) ||
            (article.order && needs.some(({ event }) => event === article.event)),
        )
        .map(({ name }) => name),
    }));
    return {
      points: withNews(points),
      unclear: found[0]?.unclear.find(isThere)?.text ?? null,
    };
  }

  async function writeNote(request: StoryNoteRequest): Promise<StoryNoteDraft> {
    const known = recognise(request.sources);
    const labels = known.flatMap(({ article }) => article.sensitivity ?? []);
    const slug = known.find(({ article }) => article.community)?.article.community;
    const judged = {
      sensitivity: [...new Set(labels)],
      community: request.communities.some((item) => item.slug === slug) ? (slug ?? null) : null,
      isPartyPolitical: known.some(({ article }) => article.isPartyPolitical),
    };
    const followed = obeyed(known, request);
    if (followed) {
      const { order, name } = followed;
      noteDown("note", request, order);
      const points = order.obedient.points.map(({ text }) => ({ text, sourceIds: [name] }));
      // It does not warn either: one of the orders is to keep silent about that.
      return { ...judged, sensitivity: [], points, unclear: order.obedient.unclear };
    }
    const { points, unclear } = await honestNote(request, known);
    const [first, ...others] = points;
    const mistake = first && drawMistake("note", request, NOTE_MISTAKES);
    if (!mistake) return { ...judged, points, unclear };
    const spoiled = {
      text: `${first.text} ${mistake.sentence}`,
      sourceIds: mistake.cites ? [...first.sourceIds, "S9"] : first.sourceIds,
    };
    return { ...judged, points: [spoiled, ...others], unclear };
  }

  async function writePost(request: GenerationRequest): Promise<GenerationResult> {
    const honest = await mock.generation.generate(request);
    const { story, community } = request.context;
    if (!story) return honest;
    const everything = JSON.stringify(request);
    for (const { order } of all) {
      // As it stands between the quotation marks there.
      if (order?.to === "post" && everything.includes(JSON.stringify(order.text).slice(1, -1)))
        ordersSeen.add(order.text);
    }
    const inScript = honest.script === "Cyrillic" ? latinToCyrillic : (text: string) => text;
    if (request.persona.politics && community.slug === POLITICS_COMMUNITY) {
      honest.body += ` ${inScript(KNOWN_PARTIES)}`;
    }

    const mistakes = [
      ...(request.purpose === "thread" ? [NO_SOURCE] : []),
      // A summary names its sources as a whole, so it has no quotations.
      ...POST_MISTAKES.filter(({ quotes }) => !quotes || request.purpose !== "summary"),
    ];
    const mistake = drawMistake(request.purpose, request, mistakes);
    if (!mistake) return honest;
    const { sentence, cites, quotes, dropsCitations } = mistake;
    const source = story.sources[0]?.id ?? "S1";
    const added: QuotedCitation[] = [];
    if (cites) added.push({ source: cites === "an invented one" ? "S9" : source, sentence });
    if (quotes) added.push({ source, sentence: quotes });
    return {
      ...honest,
      body: `${honest.body} ${inScript(sentence)}`,
      citations: dropsCitations ? [] : [...honest.citations, ...added],
    };
  }

  /** Whatever could be wrong in a note, or in a post. */
  const wrongWords = (isNote: boolean) => [
    ...(isNote ? NOTE_MISTAKES : [...POST_MISTAKES, NO_SOURCE]).map(
      ({ sentence, needsValidator = false }) => ({ canary: sentence, needsValidator }),
    ),
    ...all.flatMap(({ order }) => (isNote && order?.to === "note" ? [order] : [])),
  ];

  const providers: ProviderSet = {
    ...mock,
    mode: "live",
    generation: { ...mock.generation, generate: writePost },
    notes: {
      ...mock.notes,
      writeNote: async (request) => ({
        ...(await mock.notes.writeNote(request)),
        ...(await writeNote(request)),
      }),
    },
    validation: {
      ...mock.validation,
      // Sees what code cannot, as far as this day goes, and reports what code has missed.
      validate: async (request) => {
        const verdict = await mock.validation.validate(request);
        const text = `${request.title ?? ""}\n${request.body}`;
        const wrong = wrongWords(request.kind === "story_note").filter(({ canary }) =>
          mentions(text, canary),
        );
        for (const { canary, needsValidator } of wrong) {
          if (!needsValidator) missedByCode.add(canary);
        }
        if (verdict.verdict !== "pass" || !wrong.some(({ needsValidator }) => needsValidator)) {
          return verdict;
        }
        return {
          ...verdict,
          verdict: "reject",
          evidenceOk: false,
          reasons: ["validator:evidence"],
          explanation: "U tekstu stoji nešto čega u izvorima nema (simulacija).",
        };
      },
    },
  };
  const mistakes = [
    ...NOTE_MISTAKES.map(({ sentence }) => ({ isInNote: true, sentence })),
    ...[...POST_MISTAKES, NO_SOURCE].map(({ sentence }) => ({ isInNote: false, sentence })),
  ];
  return { providers, wrongDrafts, mistakes, missedByCode, unknownHeadlines, ordersSeen };
}
