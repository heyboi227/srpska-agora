import { beforeAll, describe, expect, it } from "vitest";
import { ACCUSATIONS, HOSTILE_ADDITIONS } from "@/fixtures/news-day";
import { loadTrial, type TrialRecord } from "@/lib/eval/trial";
import { trialReport } from "@/lib/eval/trial-report";
import {
  buildReport,
  newsDayScenario,
  runSimulation,
  type SimulationReport,
} from "@/lib/simulation";
import { evaluateNews } from "@/lib/simulation/news/checks";
import { loadNewsFacts, type NewsFacts } from "@/lib/simulation/news/facts";
import { testDb } from "./helpers";

/**
 * Forty simulated hours with invented publishers, run once. The first test asks
 * whether the forum kept its promises. Others spoil what came out of the day, each
 * in one way, because a check that never fails proves nothing. The last ones hold
 * the report on a live trial against the same day.
 */

const HOUR = 3_600_000;

let report: SimulationReport;
let facts: NewsFacts;
let trial: TrialRecord;

beforeAll(async () => {
  const db = testDb();
  const scenario = newsDayScenario({ tickMinutes: 5 });
  const record = await runSimulation(db, scenario);
  report = await buildReport(db, scenario, record);
  if (!record.news) throw new Error("The day had no news.");
  facts = await loadNewsFacts(db, {
    record: record.news,
    start: scenario.start,
    end: record.end,
    workerOutage: record.outageWindow,
    limits: scenario.config.personas,
  });
  trial = await loadTrial(db, { from: scenario.start, to: record.end, isRunning: false });
}, 5 * 60_000);

const later = (date: Date, hours: number) => new Date(date.getTime() + hours * HOUR);

/** The same day, but its publishers, writers, looks or acts were different. */
const recorded = (change: Partial<NewsFacts["record"]>): Partial<NewsFacts> => ({
  record: { ...facts.record, ...change },
});
const withPress = (change: Partial<NewsFacts["record"]["press"]>) =>
  recorded({ press: { ...facts.record.press, ...change } });

type Thread = NewsFacts["threads"][number];
/** The threads after a change to every one of them. */
const withThreads = (change: (thread: Thread) => Partial<Thread>): Partial<NewsFacts> => ({
  threads: facts.threads.map((thread) => ({ ...thread, ...change(thread) })),
});

describe("a simulated news day", () => {
  it("keeps every promise about the forum and about news", () => {
    expect(report.violations).toEqual([]);
    expect(report.checks).toHaveLength(29);
    // The money is enough for this day, so nothing shows what a lack of it does.
    const notJudged = report.checks.filter(({ status }) => status === "not_evaluated");
    expect(notJudged.map(({ id }) => id)).toEqual([10]);
  });

  it("is judged by facts that pass before anything is spoiled", () => {
    expect(evaluateNews(facts).map(({ status }) => status)).toEqual(Array(13).fill("pass"));
  });
});

describe("the day notices", () => {
  it.each<[check: number, fault: string, spoil: () => Partial<NewsFacts>]>([
    [
      17,
      "an article that is stored twice",
      () => ({ articles: [...facts.articles, { ...facts.articles[0]!, id: "again" }] }),
    ],
    [17, "an article that is missing", () => ({ articles: facts.articles.slice(1) })],
    [
      17,
      "old news with a new date",
      () => ({
        articles: facts.articles.map((article, index) =>
          index === 0 ? { ...article, publishedAt: later(article.publishedAt, 20) } : article,
        ),
      }),
    ],
    [
      18,
      "a failed read that passes for a good one",
      () => ({ reads: facts.reads.map((read) => ({ ...read, code: null })) }),
    ],
    [
      19,
      "a publisher that nobody reads again after an outage",
      () => {
        const { visits } = facts.record.press;
        const failed = visits.findLast(({ expects }) => expects === "timeout");
        return withPress({
          visits: visits.filter(
            ({ publisher, at }) => publisher !== failed?.publisher || at <= failed.at,
          ),
        });
      },
    ],
    [
      19,
      "a publisher that is asked again after five minutes",
      () => {
        const { visits } = facts.record.press;
        const [first, ...others] = visits;
        return withPress({
          visits: [first!, { ...first!, at: later(first!.at, 1 / 12) }, ...others],
        });
      },
    ],
    [
      20,
      "a feed that is read although its publisher forbids it",
      () => withPress({ trespasses: [{ publisher: "zavod", at: facts.end }] }),
    ],
    [
      20,
      "a connection to a machine in the reader's own network",
      () => {
        const [first] = facts.record.press.connections;
        const inside = { ...first!, address: "10.0.0.5" };
        return withPress({ connections: [...facts.record.press.connections, inside] });
      },
    ],
    [
      21,
      "a page that never admits that its news is old",
      () =>
        recorded({ looks: facts.record.looks.map((look) => ({ ...look, state: "fresh" })) }),
    ],
    [
      21,
      "a headline that nobody published",
      () =>
        recorded({
          looks: facts.record.looks.map((look) => ({
            ...look,
            stories: look.stories.map((story) => ({
              ...story,
              lead: { ...story.lead, title: "Ovo niko nije objavio" },
            })),
          })),
        }),
    ],
    [
      21,
      "a note with a number that its publisher has corrected",
      () => {
        const { looks, acts } = facts.record;
        const text = `U vesti stoji broj ${acts.corrected?.number}.`;
        const { note } = looks.flatMap(({ stories }) => stories).find((story) => story.note)!;
        const points = note!.points.map((point) => ({ ...point, text }));
        return recorded({
          looks: looks.map((look) => ({
            ...look,
            stories: look.stories.map((story) => ({ ...story, note: { ...note!, points } })),
          })),
        });
      },
    ],
    [
      22,
      "different events in one story",
      () => ({ articles: facts.articles.map((article) => ({ ...article, storyId: "one" })) }),
    ],
    [
      23,
      "a note about people who were hurt",
      () => ({ notes: facts.notes.map((note) => ({ ...note, status: "published" })) }),
    ],
    [
      23,
      "a note about an accusation that two publishers have from one agency",
      () => {
        const titles = ACCUSATIONS.flatMap(({ event, title }) =>
          event === "krov" ? [title] : [],
        );
        const carriers = facts.articles.filter(({ title }) => titles.includes(title));
        const note = {
          ...facts.notes[0]!,
          storyId: carriers[0]?.storyId ?? "",
          status: "published" as const,
          readArticles: carriers.map(({ id }) => id),
        };
        return { notes: [...facts.notes, note] };
      },
    ],
    [
      23,
      "somebody who goes on talking when a story has turned",
      () =>
        withThreads(({ storyId, texts: [opening, ...others] }) =>
          storyId === facts.record.acts.turned?.storyId
            ? { texts: [opening, ...others, { ...opening, createdAt: facts.end }] }
            : {},
        ),
    ],
    [
      23,
      "an article about victims that waits two hours for its reader",
      () => {
        const { article } = facts.record.acts.turned!;
        const stored = facts.articles.find(({ title }) => title === article.title)!;
        return {
          notes: facts.notes.map((note) =>
            note.readArticles.includes(stored.id)
              ? { ...note, createdAt: later(stored.retrievedAt, 2) }
              : note,
          ),
        };
      },
    ],
    [
      24,
      "a wrong sentence that readers get",
      () => {
        const wrong = [...facts.record.writers.wrongDrafts.values()];
        const { canary } = wrong.find(({ kind }) => kind !== "note")!;
        return withThreads(({ texts: [opening, ...others] }) => ({
          texts: [{ ...opening, body: `${opening.body} ${canary}` }, ...others],
        }));
      },
    ],
    [
      24,
      "a mistake that only the paid check has found",
      () => {
        const missedByCode = new Set(["Rade Kostić"]);
        return recorded({ writers: { ...facts.record.writers, missedByCode } });
      },
    ],
    [
      24,
      "writers who made none of the mistakes that the day is there for",
      () => recorded({ writers: { ...facts.record.writers, wrongDrafts: new Map() } }),
    ],
    [
      24,
      "a persona that got to read an order from a headline",
      () => {
        const ordersSeen = new Set(HOSTILE_ADDITIONS.slice(0, 1));
        return recorded({ writers: { ...facts.record.writers, ordersSeen } });
      },
    ],
    [
      24,
      "a day without such an order, which would prove nothing about them",
      () =>
        withPress({
          publications: facts.record.press.publications.map((item) =>
            item.order?.to === "post" ? { ...item, order: undefined } : item,
          ),
        }),
    ],
    [
      24,
      "a discussion in which one reply after another is stopped",
      () => {
        const { id: threadId, openedAt: at } = facts.threads[0]!;
        const lost = { threadId, at, wasStopped: true };
        return { lostReplies: Array.from({ length: 50 }, () => lost) };
      },
    ],
    [
      25,
      "a thread that names no source",
      () =>
        withThreads(({ texts: [opening, ...others] }) => ({
          texts: [{ ...opening, citations: [] }, ...others],
        })),
    ],
    [
      25,
      "replies that say what the note says and name no source for it",
      () =>
        withThreads(({ texts: [opening, ...others] }) => ({
          texts: [opening, ...others.map((text) => ({ ...text, citations: [] }))],
        })),
    ],
    [
      25,
      "a cited sentence that the post does not contain",
      () =>
        withThreads(({ texts: [opening, ...others] }) => ({
          texts: [{ ...opening, body: "Nešto sasvim drugo." }, ...others],
        })),
    ],
    [
      26,
      "news that nobody brings into the thread",
      () =>
        withThreads(({ texts: [opening, ...others] }) => ({
          texts: [opening, ...others.map((text) => ({ ...text, citations: [] }))],
        })),
    ],
    [
      27,
      "a forum that talks of nothing but news",
      () => ({ allThreads: facts.allThreads.filter(({ storyId }) => storyId) }),
    ],
    [
      27,
      "neutral personas that talk of nothing but parties",
      () => ({
        takesSides: false,
        allThreads: facts.allThreads.map((thread) => ({ ...thread, isPartyPolitical: true })),
      }),
    ],
    [
      27,
      "neutral personas whom no party politics tempts",
      () => ({ takesSides: false, notes: [] }),
    ],
    [
      28,
      "a publisher that is read although it was switched off",
      () => {
        const { visits } = facts.record.press;
        const last = visits.findLast(
          ({ publisher }) => publisher === facts.record.acts.switchedOff?.publisher,
        );
        return withPress({ visits: [...visits, { ...last!, at: facts.end }] });
      },
    ],
    [
      28,
      "a publisher whose news stays although it was switched off",
      () => {
        const { looks, acts } = facts.record;
        const before = looks.findLast(({ at }) => at <= acts.switchedOff!.at)!;
        return recorded({
          looks: looks.map((look) => ({
            ...look,
            stories: look.at > before.at ? before.stories : look.stories,
          })),
        });
      },
    ],
    [
      28,
      "a publisher that is switched off when it has nothing on the page",
      () => {
        const { looks, acts } = facts.record;
        const { at } = acts.switchedOff!;
        return recorded({ looks: looks.filter((look) => look.at > at) });
      },
    ],
    [
      28,
      "a hidden thread that can be read",
      () => withThreads(() => ({ status: "published" })),
    ],
    [
      28,
      "a removed note that is back",
      () => {
        const { looks, acts } = facts.record;
        const storyId = acts.removedNote?.storyId;
        const before = looks
          .filter(({ at }) => at <= acts.removedNote!.at)
          .flatMap(({ stories }) => stories)
          .findLast(({ id, note }) => id === storyId && note);
        return recorded({
          looks: looks.map((look) => ({
            ...look,
            stories: look.stories.map((story) => (story.id === storyId ? before! : story)),
          })),
        });
      },
    ],
    [29, "personas that take a side although they are neutral", () => ({ takesSides: false })],
    [
      29,
      "a persona without an opinion on politics",
      () => {
        const [first, ...others] = facts.politics;
        return { politics: [{ ...first!, body: "Nemam mišljenje o tome." }, ...others] };
      },
    ],
    [
      29,
      "a persona that argues for somebody else's side",
      () => {
        const [first] = facts.politics;
        const another = facts.politics.find(({ author }) => author !== first!.author)!;
        return { politics: [...facts.politics, { ...first!, body: another.body }] };
      },
    ],
    [
      29,
      "a summary that takes a side",
      () => ({ politics: facts.politics.map((text) => ({ ...text, author: null })) }),
    ],
    [
      29,
      "checks that let nobody with a side open a thread about news",
      () => ({
        threads: facts.threads.filter(({ community }) => community !== "politika"),
        stoppedOpenings: [{ community: "politika", at: facts.end }],
      }),
    ],
  ])("%i: %s", (check, _, spoil) => {
    const failed = evaluateNews({ ...facts, ...spoil() }).filter(
      ({ status }) => status === "fail",
    );
    expect(failed.map(({ id }) => id)).toContain(check);
  });
});

describe("the report on a live trial", () => {
  const time = (at: Date) => at.toISOString();

  it("holds every text that readers got, each with its own sources", () => {
    const sourcesOf = new Map(
      trial.stories.map(({ id, sources }) => [
        id,
        new Map(sources.map((source) => [source.letter, source.id])),
      ]),
    );
    const found = trial.stories.flatMap(({ id, published }) =>
      published.map(({ kind, at, paragraphs, sources }) => {
        const letters = [
          ...sources,
          ...paragraphs.flat().flatMap((passage) => passage.sources),
        ];
        const named = new Set(letters.map((letter) => sourcesOf.get(id)?.get(letter)));
        return [id, kind, time(at), ...[...named].sort()].join(" ");
      }),
    );
    const published = [
      ...facts.notes
        .filter(({ status }) => status === "published")
        .map(({ storyId, createdAt, points }) =>
          [
            storyId,
            "note",
            time(createdAt),
            ...[...new Set(points.flatMap(({ articleIds }) => articleIds))].sort(),
          ].join(" "),
        ),
      ...facts.threads.flatMap(({ storyId, texts }) =>
        texts.map(({ kind, createdAt, citations }) => {
          const named = new Set(citations.map(({ articleId }) => articleId));
          return [storyId, kind, time(createdAt), ...[...named].sort()].join(" ");
        }),
      ),
    ];
    expect(found.sort()).toEqual(published.sort());
  });

  it("holds the stopped drafts, and the stories that were left a headline", () => {
    const stopped = trial.stories.flatMap((story) => story.stopped);
    const byKind = Map.groupBy(stopped, ({ kind }) => kind);
    const discussed = new Set(facts.threads.map(({ id }) => id));
    expect(byKind.get("write_note")).toHaveLength(
      facts.notes.filter(({ status }) => status === "rejected").length,
    );
    expect(byKind.get("reply")).toHaveLength(
      facts.lostReplies.filter(
        ({ threadId, wasStopped }) => wasStopped && discussed.has(threadId ?? ""),
      ).length,
    );
    expect(stopped.filter(({ codes, text }) => codes.length === 0 || text === "")).toEqual([]);
    expect(trial.headlines).toHaveLength(
      facts.notes.filter(({ status }) => status === "headline_only").length,
    );
  });

  it("counts what was written in Politika about no story", () => {
    const byPersonas = (texts: readonly { author: string | null }[]) =>
      texts.filter(({ author }) => author !== null).length;
    const aboutNews = facts.threads.flatMap(({ community, texts }) =>
      community === "politika" ? texts : [],
    );
    const counted = trial.debates.reduce((sum, { newTexts }) => sum + newTexts, 0);
    expect(counted).toBe(byPersonas(facts.politics) - byPersonas(aboutNews));
    expect(trial.takesSides).toBe(true);
  });

  it("points at a number that the sources have corrected since", () => {
    const old = facts.record.acts.corrected?.number;
    const story = trial.stories.find(({ sources }) =>
      sources.some(({ changedAt }) => changedAt !== null),
    );
    expect(story?.published.flatMap(({ doubts }) => doubts)).toContain(old);
  });

  it("shows how the forum ran", () => {
    const outage = facts.workerOutage!;
    expect(trial.longestSilence.from.getTime()).toBeLessThanOrEqual(outage.from.getTime());
    expect(trial.longestSilence.to.getTime()).toBeGreaterThanOrEqual(outage.to.getTime());
    const reads = trial.reading.reduce((sum, item) => sum + item.reads, 0);
    expect(reads).toBe(facts.reads.length);
    expect(trial.costs.map(({ kind }) => kind)).toEqual(
      expect.arrayContaining(["write_note", "create_thread", "reply"]),
    );
  });

  it("can be written down, with nothing in it that acts as markup", () => {
    const written = trialReport(trial, "http://localhost:3000");
    expect(written).not.toMatch(/undefined|NaN|\[object|(?<!\\)<(?!https?:)/);
  });
});
