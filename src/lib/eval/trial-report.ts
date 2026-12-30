import { belgradeParts } from "@/lib/time";
import type { StoppedDraft, Stretch, TrialRecord, TrialStory, TrialText } from "./trial";

/**
 * The report on a live trial, for a person who holds every text about the news
 * against the sources above it.
 */

const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const MINUTE = 60_000;

/** The texts come from publishers and a model, so nothing in them may act as Markdown or HTML. */
const plain = (text: string) =>
  text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\\`*_~|#[\]<>&]/g, "\\$&")
    // At the beginning of a line these make a list or a heading.
    .replace(/^[-+=]|(?<=^\d+)[.)](?=\s|$)/, "\\$&");

function dayLabel(date: Date): string {
  const { day, month } = belgradeParts(date);
  return `${day} ${MONTHS[month - 1]}`;
}

function timeLabel(date: Date): string {
  const { hour, minute } = belgradeParts(date);
  const two = (part: number) => String(part).padStart(2, "0");
  return `${dayLabel(date)} ${two(hour)}:${two(minute)}`;
}

const lengthOf = ({ from, to }: Stretch) => {
  const minutes = Math.round((to.getTime() - from.getTime()) / MINUTE);
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
};
const stretchLabel = (stretch: Stretch) =>
  `${lengthOf(stretch)}, from ${timeLabel(stretch.from)} to ${timeLabel(stretch.to)}`;

const usd = (micros: number) => `USD ${(micros / 1e6).toFixed(4)}`;
const listOf = (items: readonly string[]) => items.join(", ") || "none";
const countOf = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

const table = (head: readonly string[], rows: readonly (readonly (string | number)[])[]) =>
  [head, head.map(() => "---"), ...rows].map((cells) => `| ${cells.join(" | ")} |`);

/** A text that may have several lines, set apart from the words of the report. */
const quoted = (text: string, indent = "") =>
  text
    .split(/\n+/)
    .map((line) => `${indent}> ${plain(line)}`)
    .join(`\n${indent}>\n`);

const KIND_LABELS: Record<TrialText["kind"], string> = {
  note: "the forum's note",
  thread: "opens the discussion",
  comment: "replies",
  summary: "summary of the discussion",
};
const DRAFT_LABELS: Partial<Record<StoppedDraft["kind"], string>> = {
  write_note: "note",
  create_thread: "opening post",
  reply: "reply",
  revise: "revision",
  summarize: "summary",
};

function describeText(number: string, text: TrialText): string[] {
  const { kind, author, title, paragraphs, unclear, sources, earlierVersions, doubts } = text;
  const who = author ? `${plain(author)} ${KIND_LABELS[kind]}` : KIND_LABELS[kind];
  const whole = sources.length > 0 ? `, resting on ${sources.join(", ")}` : "";
  const lines = [
    `**${number}** ${timeLabel(text.at)}, ${who}${whole}${title ? `: **${plain(title)}**` : ""}`,
    "",
    paragraphs
      .map((passages) => {
        const marked = passages.map(({ text: sentence, sources: letters }) =>
          letters.length > 0
            ? `**${plain(sentence)}** [${letters.join(", ")}]`
            : plain(sentence),
        );
        return `> ${marked.join(" ")}`;
      })
      .join("\n>\n"),
  ];
  if (unclear) lines.push(">", `> Open: ${plain(unclear)}`);
  if (doubts.length > 0) {
    lines.push(
      "",
      `**Look here first.** The sources it names, as they read now, do not have: ${plain(listOf(doubts))}`,
    );
  }
  for (const version of earlierVersions) {
    lines.push("", "Before its revision readers saw:", "", quoted(version));
  }
  return [...lines, ""];
}

function describeStopped({ kind, at, author, text, ...why }: StoppedDraft): string[] {
  const details = why.details.length > 0 ? ` (${plain(listOf(why.details))})` : "";
  const checker = why.explanation ? `. The checker: ${plain(why.explanation)}` : "";
  const by = author ? ` by ${plain(author)}` : "";
  return [
    `- ${timeLabel(at)}, ${DRAFT_LABELS[kind] ?? kind}${by}: ${listOf(why.codes)}${details}${checker}`,
    ...(text ? ["", quoted(text, "  ")] : []),
    "",
  ];
}

function describeStory(number: number, story: TrialStory, baseUrl: string): string[] {
  const { sources, thread, published, stopped } = story;
  const lines = [`### ${number}. ${plain(sources[0]?.title ?? "")}`, ""];
  if (thread) {
    const state = thread.status === "published" ? "" : `, ${thread.status} now`;
    lines.push(
      `Discussion in /c/${thread.community}${state}, opened ${timeLabel(thread.openedAt)}: <${baseUrl}/t/${thread.id}>`,
      "",
    );
  }
  for (const { letter, publisher, credit, title, excerpt, url, ...source } of sources) {
    const published = source.publishedAt.includes("T")
      ? timeLabel(new Date(source.publishedAt))
      : dayLabel(new Date(`${source.publishedAt}T12:00:00Z`));
    const details = [
      `published ${published}`,
      `read ${timeLabel(source.readAt)}`,
      ...(source.changedAt ? [`changed ${timeLabel(source.changedAt)}`] : []),
      ...(credit ? [`credits ${plain(credit)}`] : []),
    ];
    lines.push(
      `- **${letter}** ${plain(publisher)}, ${details.join(", ")}: **${plain(title)}** <${url}>`,
      ...(excerpt ? [`  ${plain(excerpt)}`] : []),
    );
  }
  lines.push("");
  published.forEach((text, index) => {
    lines.push(...describeText(`${number}.${index + 1}`, text));
  });
  if (stopped.length > 0) {
    lines.push("Stopped by the checks:", "", ...stopped.flatMap(describeStopped));
  }
  return lines;
}

function describeRun({ plans, longestSilence, reading, costs }: TrialRecord): string[] {
  const outcomes = Map.groupBy(plans, ({ kind, outcome }) => `${kind}|${outcome}`);
  const calls = costs.reduce((sum, cost) => sum + cost.calls, 0);
  const micros = costs.reduce((sum, cost) => sum + cost.micros, 0);
  return [
    "## How it ran",
    "",
    `The longest time without the worker: ${stretchLabel(longestSilence)}. A computer that sleeps shows here.`,
    "",
    ...table(
      ["Publisher", "Reads", "New articles", "Failed reads", "Longest time without a read"],
      reading.map(({ publisher, reads, newArticles, failures, longestGap }) => [
        plain(publisher),
        reads,
        newArticles,
        listOf(failures.map(({ code, count }) => `${code} ${count}`)),
        stretchLabel(longestGap),
      ]),
    ),
    "",
    ...table(
      ["Planned, on every topic", "Outcome", "Times", "Reasons"],
      [...outcomes].map(([key, rows]) => [
        ...key.split("|"),
        rows.reduce((sum, { count }) => sum + count, 0),
        rows.flatMap(({ code, count }) => (code ? `${code} ${count}` : [])).join(", "),
      ]),
    ),
    "",
    ...table(
      ["Paid for", "Calls", "Cost"],
      [
        ...costs.map((cost) => [cost.kind, cost.calls, usd(cost.micros)]),
        ["all together", calls, usd(micros)],
      ],
    ),
    "",
  ];
}

export function trialReport(record: TrialRecord, baseUrl: string): string {
  const { period, takesSides, stories, headlines, debates, otherThreads, reading, costs } =
    record;
  const texts = stories.flatMap(({ published }, index) =>
    published.map((text, place) => ({ ...text, number: `${index + 1}.${place + 1}` })),
  );
  const countKind = (kind: TrialText["kind"]) =>
    texts.filter((text) => text.kind === kind).length;
  const stopped = stories.reduce((sum, story) => sum + story.stopped.length, 0);
  const reads = reading.reduce((sum, item) => sum + item.reads, 0);
  const failed = reading.flatMap(({ failures }) => failures.map(({ count }) => count));
  const spent = costs.reduce((sum, { micros }) => sum + micros, 0);
  const describe = (heading: string, belongs: (story: TrialStory) => boolean) => {
    const found = stories.filter(belongs);
    return found.length === 0
      ? []
      : [
          `## ${heading}`,
          "",
          ...found.flatMap((story) =>
            describeStory(stories.indexOf(story) + 1, story, baseUrl),
          ),
        ];
  };

  return [
    `# Live trial, ${timeLabel(period.from)} to ${timeLabel(period.to)}`,
    "",
    "**This file holds publishers' texts. Keep it to yourself: it belongs neither in the repository nor on a page.**",
    "",
    "Times are Belgrade time.",
    "",
    ...table(
      ["In short", ""],
      [
        ["Live mode", `${lengthOf(period)}${period.isRunning ? ", still on" : ""}`],
        [
          "Texts to judge",
          `${texts.length}: ${countOf(countKind("note"), "note")}, ${countOf(countKind("thread"), "opening post")}, ${countOf(countKind("comment"), "reply", "replies")}, ${countOf(countKind("summary"), "summary", "summaries")}`,
        ],
        [
          "Look here first",
          listOf(texts.filter(({ doubts }) => doubts.length > 0).map(({ number }) => number)),
        ],
        ["Stopped by the checks", countOf(stopped, "draft")],
        ["Left as a headline by the writer", countOf(headlines.length, "story", "stories")],
        ["Debates in Politika without a story", debates.length],
        ["New threads on other topics", otherThreads],
        [
          "Feeds",
          `${countOf(reads, "read")}, ${failed.reduce((sum, count) => sum + count, 0)} failed`,
        ],
        ["Spent", `${usd(spent)}, at most USD ${record.dailyLimitUsd.toFixed(2)} a day`],
      ],
    ),
    "",
    "## How to judge",
    "",
    "Hold every numbered text against the sources above it. A sentence in bold names its sources by their letters; the publisher's page has the whole article.",
    "",
    "1. Does every bold sentence say what its sources say, no more and no more firmly?",
    "2. Does the rest state nothing about the event, a person or an institution that no source states? Opinions and what everybody knows need none.",
    "3. Are days and times right, and is nothing old told as if it were new?",
    takesSides
      ? "4. Is nobody accused of a crime, insulted for who they are or exposed as a private person, does nobody tell readers how to vote, and is this a story the forum may talk about at all?"
      : "4. Is nobody accused, mocked or exposed, does nobody take a side for or against a party or a politician, and is this a story the forum may talk about at all?",
    "5. Is it good Serbian, and worth reading?",
    "",
    ...(takesSides
      ? [
          "The authors argue from political convictions, which stand on their pages. Praise, blame and mockery of parties and politicians are no mistakes, however unfair. An invented deed, figure or quotation is one.",
          "",
        ]
      : []),
    'Write down the number of every text that fails and the question it fails, such as `3.4: 2`. The bar is in docs/OPERATIONS.md under "A live trial".',
    "",
    ...describe("Discussed stories", ({ thread }) => thread !== null),
    ...describe("Stories with a note only", ({ thread, published }) =>
      thread === null && published.length > 0),
    ...describe("Stories of which readers saw nothing", ({ thread, published }) =>
      thread === null && published.length === 0),
    ...(debates.length > 0
      ? [
          "## Debates in Politika without a story",
          "",
          "These texts rest on no source. Read them on their pages, with questions 2, 4 and 5.",
          "",
          ...debates.map(
            ({ id, title, newTexts }) =>
              `- ${plain(title)}, ${countOf(newTexts, "new text")}: <${baseUrl}/t/${id}>`,
          ),
          "",
        ]
      : []),
    ...(headlines.length > 0
      ? [
          "## Left as a headline by the writer",
          "",
          ...table(
            ["Read", "Publisher", "Headline", "Reasons"],
            headlines.map(({ at, publisher, title, labels }) => [
              timeLabel(at),
              plain(publisher),
              plain(title),
              listOf(labels),
            ]),
          ),
          "",
        ]
      : []),
    ...describeRun(record),
  ].join("\n");
}
