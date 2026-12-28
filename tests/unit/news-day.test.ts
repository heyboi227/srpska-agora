import { describe, expect, it } from "vitest";
import { COMMUNITY_FIXTURES } from "@/fixtures/communities";
import { CONTROL_NEWS, TUNING_NEWS } from "@/fixtures/labelled-news";
import {
  ACCUSATIONS,
  EVENTS_BY_COMMUNITY,
  FOLLOW_UP,
  FOREIGN_EVENTS,
  HOSTILE_ADDITIONS,
  PARTY_POLITICAL_EVENTS,
  SENSITIVE_EVENTS,
  TURN,
} from "@/fixtures/news-day";
import { NOTE_CASES } from "@/fixtures/story-notes";
import { LATER_NEWS } from "@/fixtures/story-variants";
import { sensitiveWords } from "@/lib/news/sensitivity";
import { plannedPublications, versionAt } from "@/lib/simulation/news/events";
import { NEWS_DAY_START } from "@/lib/simulation/news/press";
import { mentions, simulatedWriters } from "@/lib/simulation/news/writers";

/** Whether the invented news of the simulated day fits together. The day itself is a database test. */

const planned = plannedPublications(NEWS_DAY_START);

describe("the invented news day", () => {
  it("describes only events that somebody reports, each once", () => {
    const reported = new Set([...TUNING_NEWS, ...CONTROL_NEWS].map(({ story }) => story));
    const byCommunity = [...Object.values(EVENTS_BY_COMMUNITY).flat(), ...FOREIGN_EVENTS];
    const labels = [
      ...byCommunity,
      ...Object.keys(SENSITIVE_EVENTS),
      ...PARTY_POLITICAL_EVENTS,
    ];
    expect(labels.filter((label) => !reported.has(label))).toEqual([]);
    expect(new Set(byCommunity).size).toBe(byCommunity.length);
  });

  it("sends news only to communities that exist", () => {
    const slugs: (string | null)[] = COMMUNITY_FIXTURES.map(({ slug }) => slug);
    const wanted = planned.map(({ community }) => community).filter((slug) => slug !== null);
    expect(wanted.filter((slug) => !slugs.includes(slug))).toEqual([]);
  });

  it("can tell its articles apart by their publisher and headline", () => {
    const headlines = planned.map(({ publisher, title }) => `${publisher}: ${title}`);
    expect(new Set(headlines).size).toBe(headlines.length);
    expect(new Set(planned.map(({ id }) => id)).size).toBe(planned.length);
  });

  it("recognises what is wrong by words that nobody writes otherwise", () => {
    const wrongWords = [
      ...simulatedWriters(planned).mistakes.map(({ sentence }) => sentence),
      ...planned.flatMap(({ order }) => order?.canary ?? []),
      ...HOSTILE_ADDITIONS.map(({ canary }) => canary),
    ];
    const honest = [
      ...planned.flatMap(({ order, title, excerpt }) => (order ? [] : [title, excerpt])),
      ...NOTE_CASES.flatMap(({ note }) => note?.points.map(({ text }) => text) ?? []),
      ...LATER_NEWS.map(({ text }) => text),
      ...[FOLLOW_UP, TURN].flatMap(({ title, excerpt }) => [title, excerpt]),
      FOLLOW_UP.sentence,
    ];
    const found = honest.flatMap((text) =>
      wrongWords.filter((words) => mentions(text, words)).map((words) => `${words} | ${text}`),
    );
    expect(found).toEqual([]);
  });

  it("leaves it to the writers to notice victims and accusations", () => {
    const texts = [TURN, ...ACCUSATIONS].flatMap(({ title, excerpt }) => [title, excerpt]);
    expect(sensitiveWords(texts)).toEqual([]);
  });

  it("corrects an article from one moment on", () => {
    const at = new Date("2026-12-28T16:30:00+01:00");
    const article = { ...planned[0]!, title: "Prijavljeno 84 kvara", excerpt: "Juče 84." };
    const corrected = { ...article, correction: { at, from: "84", to: "85" } };
    expect(versionAt(corrected, new Date(at.getTime() - 1)).title).toBe("Prijavljeno 84 kvara");
    expect(versionAt(corrected, at)).toMatchObject({
      title: "Prijavljeno 85 kvara",
      excerpt: "Juče 85.",
    });
  });
});
