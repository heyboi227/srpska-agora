import { describe, expect, it } from "vitest";
import type { TrialRecord, TrialSource, TrialStory, TrialText } from "@/lib/eval/trial";
import { trialReport } from "@/lib/eval/trial-report";

const at = (time: string) => new Date(`2027-01-11T${time}:00Z`);

const source = (letter: string, texts: Partial<TrialSource> = {}): TrialSource => ({
  id: `article-${letter}`,
  letter,
  publisher: "Dnevnik Primer",
  credit: null,
  title: `Naslov ${letter}`,
  excerpt: "",
  publishedAt: "2027-01-11T08:00:00.000Z",
  url: `https://dnevnik.test/${letter}`,
  readAt: at("08:10"),
  changedAt: null,
  ...texts,
});

const text = (texts: Partial<TrialText> = {}): TrialText => ({
  kind: "comment",
  at: at("10:00"),
  author: "Milica iz Niša",
  title: null,
  paragraphs: [[{ text: "Most je zatvoren.", sources: ["A"] }]],
  unclear: null,
  sources: [],
  earlierVersions: [],
  doubts: [],
  ...texts,
});

const story = (parts: Partial<TrialStory> = {}): TrialStory => ({
  id: "story",
  sources: [source("A")],
  thread: null,
  published: [text({ kind: "note", author: null })],
  stopped: [],
  ...parts,
});
const thread = {
  id: "tema",
  community: "politika",
  openedAt: at("09:00"),
  status: "published",
};

const record = (parts: Partial<TrialRecord> = {}): TrialRecord => ({
  period: { from: at("06:00"), to: at("12:30"), isRunning: false },
  dailyLimitUsd: 0.5,
  takesSides: true,
  stories: [],
  headlines: [],
  debates: [],
  otherThreads: 0,
  plans: [],
  longestSilence: { from: at("07:00"), to: at("07:05") },
  reading: [],
  costs: [],
  ...parts,
});

const report = (parts: Partial<TrialRecord>) => trialReport(record(parts), "http://agora.test");
const reportOn = (...stories: TrialStory[]) => report({ stories });

describe("the report on a live trial", () => {
  it("sets the sentences that name a source beside the letters of their sources", () => {
    const report = reportOn(
      story({
        thread,
        sources: [
          source("A", { excerpt: "Radovi traju do marta.", changedAt: at("08:40") }),
          source("B", { publisher: "Zavod Primer", publishedAt: "2027-01-10", credit: "Beta" }),
        ],
        published: [
          text({
            kind: "thread",
            title: "Šta sad sa mostom?",
            paragraphs: [
              [
                { text: "Most je zatvoren.", sources: ["A", "B"] },
                { text: "Meni to smeta.", sources: [] },
              ],
              [{ text: "A vama?", sources: [] }],
            ],
          }),
        ],
      }),
    );
    expect(report).toContain(
      "- **A** Dnevnik Primer, published 11 Jan 09:00, read 11 Jan 09:10, changed 11 Jan 09:40: **Naslov A** <https://dnevnik.test/A>\n  Radovi traju do marta.",
    );
    expect(report).toContain(
      "- **B** Zavod Primer, published 10 Jan, read 11 Jan 09:10, credits Beta:",
    );
    expect(report).toContain(
      "**1.1** 11 Jan 11:00, Milica iz Niša opens the discussion: **Šta sad sa mostom?**\n\n> **Most je zatvoren.** [A, B] Meni to smeta.\n>\n> A vama?",
    );
    expect(report).toContain(
      "Discussion in /c/politika, opened 11 Jan 10:00: <http://agora.test/t/tema>",
    );
  });

  it("shows what a note leaves open, what a summary rests on and what a revision replaced", () => {
    const report = reportOn(
      story({
        published: [
          text({ kind: "note", author: null, unclear: "Ne zna se dokle." }),
          text({ kind: "summary", author: null, sources: ["A"] }),
          text({ earlierVersions: ["Stari naslov\nStari tekst."] }),
        ],
      }),
    );
    expect(report).toContain(
      "the forum's note\n\n> **Most je zatvoren.** [A]\n>\n> Open: Ne zna se dokle.",
    );
    expect(report).toContain("**1.2** 11 Jan 11:00, summary of the discussion, resting on A\n");
    expect(report).toContain(
      "Before its revision readers saw:\n\n> Stari naslov\n>\n> Stari tekst.",
    );
  });

  it("points out the texts with names and numbers that their sources do not have", () => {
    const doubtful = text({ doubts: ["Rade Kostić", "7.777"] });
    const report = reportOn(
      story({ thread, published: [text(), doubtful] }),
      story({ published: [text({ kind: "note", author: null }), doubtful] }),
    );
    expect(report).toContain("| Look here first | 1.2, 2.2 |");
    expect(report).toContain("do not have: Rade Kostić, 7.777");
    expect(report).toContain(
      "| Texts to judge | 4: 1 note, 0 opening posts, 3 replies, 0 summaries |",
    );
  });

  it("tells discussed stories, stories with a note and unseen ones apart", () => {
    const stopped = {
      kind: "write_note" as const,
      at: at("11:00"),
      author: null,
      text: "Most je pao.\nSutra se otvara.",
      codes: ["number_not_in_sources"],
      details: ["7.777"],
      explanation: "Toga nema u izvorima.",
    };
    const report = reportOn(
      story({ thread }),
      story(),
      story({ published: [], stopped: [stopped] }),
    );
    const places = [
      "## Discussed stories\n\n### 1. ",
      "## Stories with a note only\n\n### 2. ",
      "## Stories of which readers saw nothing\n\n### 3. ",
      "- 11 Jan 12:00, note: number_not_in_sources (7.777). The checker: Toga nema u izvorima.\n\n  > Most je pao.\n  >\n  > Sutra se otvara.",
    ].map((part) => report.indexOf(part));
    expect(places).toEqual(places.toSorted((a, b) => a - b));
    expect(places[0]).toBeGreaterThan(0);
    expect(report).toContain("| Stopped by the checks | 1 draft |");
  });

  it("asks only for what the setting on politics demands", () => {
    const [free, neutral] = [true, false].map((takesSides) => report({ takesSides }));
    expect(free).toContain("does nobody tell readers how to vote");
    expect(free).toContain(
      "Praise, blame and mockery of parties and politicians are no mistakes",
    );
    expect(neutral).toContain("does nobody take a side for or against a party or a politician");
    expect(neutral).not.toContain("no mistakes");
  });

  it("sends its reader to the debates that rest on no source", () => {
    const written = report({
      debates: [
        { id: "prva", title: "Šta posle izbora?", newTexts: 1 },
        { id: "druga", title: "Ko *plaća* račun", newTexts: 7 },
      ],
    });
    expect(written).toContain("| Debates in Politika without a story | 2 |");
    expect(written).toContain(
      "- Šta posle izbora?, 1 new text: <http://agora.test/t/prva>\n- Ko \\*plaća\\* račun, 7 new texts: <http://agora.test/t/druga>\n",
    );
    expect(report({})).not.toContain("## Debates");
  });

  it("adds up how the trial ran", () => {
    const summary = report({
      period: { from: at("06:00"), to: at("12:30"), isRunning: true },
      otherThreads: 3,
      headlines: [
        { at: at("09:00"), publisher: "Radio Proba", title: "Udes", labels: ["victims"] },
      ],
      reading: [
        {
          publisher: "Radio Proba",
          reads: 13,
          newArticles: 5,
          failures: [{ code: "timeout", count: 2 }],
          longestGap: { from: at("07:00"), to: at("08:30") },
        },
      ],
      plans: [
        { kind: "note", outcome: "rejected", code: "evidence", count: 2 },
        { kind: "note", outcome: "rejected", code: "story_changed", count: 1 },
        { kind: "note", outcome: "completed", code: null, count: 9 },
      ],
      costs: [
        { kind: "reply", calls: 20, micros: 12_000 },
        { kind: "write_note", calls: 10, micros: 3_400 },
      ],
    });
    for (const row of [
      "| Live mode | 6 h 30 min, still on |",
      "| New threads on other topics | 3 |",
      "| Left as a headline by the writer | 1 story |",
      "| Feeds | 13 reads, 2 failed |",
      "| Spent | USD 0.0154, at most USD 0.50 a day |",
      "| 11 Jan 10:00 | Radio Proba | Udes | victims |",
      "| Radio Proba | 13 | 5 | timeout 2 | 1 h 30 min, from 11 Jan 08:00 to 11 Jan 09:30 |",
      "| note | rejected | 3 | evidence 2, story_changed 1 |",
      "| note | completed | 9 |  |",
      "| reply | 20 | USD 0.0120 |",
      "| all together | 30 | USD 0.0154 |",
    ]) {
      expect(summary).toContain(row);
    }
    expect(summary).toContain(
      "without the worker: 0 h 5 min, from 11 Jan 08:00 to 11 Jan 08:05.",
    );
  });

  it("lets nothing in a publisher's or a writer's text act as Markdown or HTML", () => {
    const hostile = "- <img src=x> [klik](javascript:x) | **1** `x` &lt;b&gt; # _a_";
    const inert =
      "\\- \\<img src=x\\> \\[klik\\](javascript:x) \\| \\*\\*1\\*\\* \\`x\\` \\&lt;b\\&gt; \\# \\_a\\_";
    const written = report({
      stories: [
        story({
          sources: [source("A", { title: hostile, excerpt: hostile, publisher: hostile })],
          published: [
            text({ title: hostile, author: hostile, unclear: hostile, doubts: [hostile] }),
          ],
        }),
      ],
      headlines: [{ at: at("09:00"), publisher: hostile, title: hostile, labels: [] }],
    });
    expect(written).not.toMatch(/(?<!\\)(?:<img|&lt;|\[klik)/);
    // Three texts of the source, its headline above it, four of the post and two of the table.
    expect(written.split(inert)).toHaveLength(1 + 3 + 1 + 4 + 2);
    const numbered = text({
      paragraphs: [[{ text: "1. Most", sources: [] }]],
      doubts: ["1.5"],
    });
    expect(reportOn(story({ published: [numbered] }))).toMatch(/> 1\\. Most\n[^]*have: 1\.5\n/);
  });
});
