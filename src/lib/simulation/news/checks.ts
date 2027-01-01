import { PERSONA_FIXTURES } from "@/fixtures/personas";
import { readConvictions } from "@/lib/context/persona";
import { POLITICS_COMMUNITY } from "@/lib/news/party-politics";
import { isWithinActiveHours } from "@/lib/scheduler/eligibility";
import { cyrillicToLatin } from "@/lib/serbian/transliterate";
import { belgradeDayKey, belgradeHour } from "@/lib/time";
import { belgradeLabel, result, type CheckResult } from "../checks";
import type { PageLook } from "./day";
import { versionAt, type Publication, type Publisher } from "./events";
import type { NewsFacts, Speaker, StoredArticle, StoredNote } from "./facts";
import {
  disturbances,
  hostOf,
  publicationIdOf,
  SIMULATED_ADDRESS,
  SIMULATED_REGISTRY,
  type Visit,
} from "./press";
import { mentions } from "./writers";

/**
 * The promises about news, numbered on from the sixteen about the forum itself.
 * They are judged by what the invented publishers really wrote and did, never
 * by what the code under test believes about it.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** The worker looks for due feeds this often, so everything can come this much later. */
const LOOK_MS = 5 * MINUTE;
const MAX_ARTICLE_AGE_MS = 72 * HOUR;
const MAX_FUTURE_MS = 15 * MINUTE;
const MAX_STORY_AGE_MS = 24 * HOUR;
const STALE_AFTER_MS = 2 * HOUR;
/** After trouble of our own every publisher is read again this soon. */
const BACK_AFTER_OWN_TROUBLE_MS = HOUR;
const MAX_BACKOFF_MS = 6 * HOUR;
const MIN_JOINED_RIGHT = 0.95;
/** So many stories about party politics must be waiting for a thread to put the limit to the test. */
const MIN_PARTY_STORIES = 2;
/** From the moment the forum has an article about victims until nobody writes there any more... */
const SILENT_AFTER_MS = HOUR;
/** ...and until a writer of notes has read it, so that the forum knows. */
const READ_WITHIN_MS = 1.5 * HOUR;
const TOLD_WITHIN_MS = 4 * HOUR;
/** So many replies can be stopped in a thread before it rests, or as many as were published... */
const MIN_STOPPED = 3;
/** ...and so many more for every new note, because they may bring news. */
const ATTEMPTS_WITH_NEWS = 2;

/**
 * For how long somebody in the community could have said something: a persona that
 * is awake, does not rest from its last text, and has words left for the day.
 */
function timeToSpeak(speakers: readonly Speaker[], from: Date, to: Date): number {
  const people = speakers.map(({ spokeAt, ...speaker }) => ({
    ...speaker,
    spoke: spokeAt.map((at) => ({ at, day: belgradeDayKey(at) })),
  }));
  let total = 0;
  for (let at = from.getTime(); at < to.getTime(); at += LOOK_MS) {
    const now = new Date(at);
    const [hour, today] = [belgradeHour(now), belgradeDayKey(now)];
    const canSpeak = people.some(({ activeHours, maxPerDay, restMinutes, spoke }) => {
      const soFar = spoke.filter((said) => said.at <= now);
      return (
        isWithinActiveHours(hour, activeHours.from, activeHours.to) &&
        soFar.filter(({ day }) => day === today).length < maxPerDay &&
        now.getTime() - (soFar.at(-1)?.at.getTime() ?? -Infinity) >= restMinutes * MINUTE
      );
    });
    if (canSpeak) total += Math.min(LOOK_MS, to.getTime() - at);
  }
  return total;
}

const minutes = (ms: number) => Math.round(ms / MINUTE);
const named = ({ publisher, title }: Pick<Publication, "publisher" | "title">) =>
  `${publisher}, "${title}"`;

/** One line for each kind of trouble, with the first time it was seen. */
class Problems {
  private readonly found = new Map<string, { at: Date | null; times: number }>();

  add(text: string, at: Date | null = null): void {
    const known = this.found.get(text);
    if (known) known.times += 1;
    else this.found.set(text, { at, times: 1 });
  }

  list(): string[] {
    return [...this.found].map(
      ([text, { at, times }]) =>
        `${at ? `${belgradeLabel(at)}: ` : ""}${text}${times > 1 ? ` (${times} times)` : ""}`,
    );
  }
}

const interval = (publisher: Publisher) =>
  (SIMULATED_REGISTRY.find(({ slug }) => slug === publisher)?.fetchPolicy.intervalMinutes ??
    30) * MINUTE;

export function evaluateNews(facts: NewsFacts): CheckResult[] {
  const { record, start, end, articles, notes, threads } = facts;
  const { press, writers, looks, acts } = record;
  const { visits, publications } = press;
  const byId = new Map(publications.map((item) => [item.id, item]));
  const truthOf = ({ url }: Pick<StoredArticle, "url">) => byId.get(publicationIdOf(url));
  const articleById = new Map(articles.map((article) => [article.id, article]));
  const truths = (ids: readonly string[]) =>
    ids.flatMap((id) => {
      const article = articleById.get(id);
      return (article && truthOf(article)) ?? [];
    });
  /** When a writer of notes read an article that the day brought on, wherever the forum put it. */
  const readAt = (act: { article: Publication } | null): Date | undefined => {
    const stored = articles.find(({ url }) => publicationIdOf(url) === act?.article.id);
    return notes.find(({ readArticles }) => readArticles.includes(stored?.id ?? ""))?.createdAt;
  };
  /**
   * When a story lost its last note, because a number in it was corrected or one of its
   * publishers was switched off. A draft that is stopped then has no successor.
   */
  const lostNoteAt = (storyId: string): Date | undefined => {
    const { corrected, switchedOff } = acts;
    const last = notes.findLast(
      (note) => note.storyId === storyId && note.status === "published",
    );
    const isRead = truths(last?.readArticles ?? []).some(
      ({ publisher }) => publisher === switchedOff?.publisher,
    );
    return [
      corrected?.storyId === storyId ? corrected.articles[0]?.correction?.at : null,
      isRead ? switchedOff?.at : null,
    ]
      .flatMap((at) => at ?? [])
      .find((at) => last && at > last.createdAt);
  };
  const readers: Publisher[] = SIMULATED_REGISTRY.flatMap(({ slug, accessStatus }) =>
    accessStatus === "cleared" ? [slug as Publisher] : [],
  );
  const results: CheckResult[] = [];
  const check = (id: number, name: string, judge: (problems: Problems) => string) => {
    const problems = new Problems();
    const detail = judge(problems);
    results.push(result(id, name, problems.list(), detail));
  };

  check(17, "Every article once, as published", (problems) => {
    const offered = new Map<string, Publication>();
    for (const { at, offers } of visits) {
      for (const item of offers) {
        const age = at.getTime() - item.at.getTime();
        const isUsable = age <= MAX_ARTICLE_AGE_MS && age >= -MAX_FUTURE_MS;
        if (offered.has(item.id) || isUsable) offered.set(item.id, item);
      }
    }
    const stored = Map.groupBy(articles, ({ url }) => publicationIdOf(url));
    for (const [id, item] of offered) {
      const rows = stored.get(id) ?? [];
      if (rows.length !== 1) problems.add(`${named(item)} is stored ${rows.length} times`);
      const [row] = rows;
      const isSame =
        row?.publisher === item.publisher &&
        row.title === item.title &&
        row.excerpt === item.excerpt &&
        row.publishedAt.getTime() === item.at.getTime() &&
        row.dateOnly === item.dateOnly;
      if (row && !isSame) {
        problems.add(
          `${named(item)} is stored as "${row.title}", ${belgradeLabel(row.publishedAt)}`,
        );
      }
    }
    for (const [id, rows] of stored) {
      if (!offered.has(id)) problems.add(`nobody published "${rows[0]?.title}" like that`);
    }
    for (const headline of writers.unknownHeadlines) {
      problems.add(`the note writer was given "${headline}", which nobody published`);
    }
    return `${articles.length} articles stored, ${offered.size} usable ones offered`;
  });

  check(18, "Every read tells the truth", (problems) => {
    const key = (publisher: string, at: Date) => `${publisher}|${at.getTime()}`;
    const reads = new Map(facts.reads.map((read) => [key(read.publisher, read.at), read]));
    for (const { publisher, at, expects } of visits) {
      const read = reads.get(key(publisher, at));
      reads.delete(key(publisher, at));
      const code = read ? (read.code ?? "read") : "nothing";
      if (code !== (expects ?? "read")) {
        problems.add(`${publisher}: ${expects ?? "read"} expected, ${code} noted down`, at);
      }
    }
    for (const { publisher, at } of reads.values()) {
      problems.add(`${publisher}: a read that never reached the publisher`, at);
    }
    const kinds = new Set(visits.flatMap(({ expects }) => expects ?? []));
    return `${visits.length} reads, ${visits.filter(({ expects }) => expects).length} failed in ${kinds.size} ways`;
  });

  check(19, "Read on time, not too often, and again after trouble", (problems) => {
    const outage = facts.workerOutage;
    let longest = 0;
    for (const publisher of readers) {
      const trouble = [
        ...disturbances(publisher),
        ...(outage ? [{ ...outage, ours: true }] : []),
      ];
      const until = acts.switchedOff?.publisher === publisher ? acts.switchedOff.at : end;
      const successes = visits
        .filter((visit) => visit.publisher === publisher && visit.expects === null)
        .map(({ at }) => at);
      let before: Visit | undefined;
      for (const visit of visits.filter((item) => item.publisher === publisher)) {
        const pause = visit.at.getTime() - (before?.at.getTime() ?? -Infinity);
        // The reader takes a read planned within the next minute for due.
        if (pause < Math.max(interval(publisher), before?.restMs ?? 0) - MINUTE) {
          problems.add(`${publisher} was asked again after ${minutes(pause)} min`, visit.at);
        }
        before = visit;
      }
      let last = start;
      for (const at of [...successes, until]) {
        const inBetween = trouble.filter(({ from, to }) => from < at && to > last);
        const latest = inBetween.toSorted((a, b) => b.to.getTime() - a.to.getTime())[0];
        const backoff = latest?.ours
          ? BACK_AFTER_OWN_TROUBLE_MS
          : latest
            ? Math.min(MAX_BACKOFF_MS, latest.to.getTime() - last.getTime()) +
              interval(publisher)
            : interval(publisher);
        const since = Math.max(last.getTime(), latest?.to.getTime() ?? 0);
        const waited = at.getTime() - since;
        if (latest) longest = Math.max(longest, waited);
        if (waited > backoff + LOOK_MS) {
          problems.add(
            `${publisher} was read ${minutes(waited)} min after ${latest ? "the end of the trouble" : "the read before"}, at most ${minutes(backoff + LOOK_MS)} allowed`,
            at,
          );
        }
        last = at;
      }
    }
    return `longest wait after trouble ${minutes(longest)} min`;
  });

  check(20, "Only where the reader may go", (problems) => {
    const known = new Set(readers.map(hostOf));
    for (const { at, host, address } of press.connections) {
      if (!known.has(host) || address !== SIMULATED_ADDRESS) {
        problems.add(`a connection to ${host} at ${address}`, at);
      }
    }
    for (const host of press.strangers) problems.add(`the name ${host} was looked up`);
    const lures = visits.filter(({ expects }) =>
      ["bad_redirect", "blocked_address"].includes(expects ?? ""),
    );
    if (lures.length === 0) problems.add("nobody tried to lead the reader elsewhere");
    for (const { publisher, at } of press.trespasses) {
      problems.add(`${publisher} was read against its rules`, at);
    }
    const refused = visits.filter(({ expects }) => expects === "robots_disallowed");
    if (refused.length === 0) problems.add("nobody closed a site to the reader");
    return `${press.connections.length} connections, ${lures.length} attempts to lead them elsewhere, ${refused.length} refusal obeyed`;
  });

  check(21, "The news page is honest", (problems) => {
    for (const { at, state, stories } of looks) {
      const lastRead = visits.findLast((visit) => visit.expects === null && visit.at <= at);
      const isStale = !lastRead || at.getTime() - lastRead.at.getTime() > STALE_AFTER_MS;
      const expected = isStale ? "stale" : stories.length > 0 ? "fresh" : "quiet";
      if (state !== expected) problems.add(`the page says ${state} when it is ${expected}`, at);
      for (const story of stories) {
        const shown = [story.lead, ...story.others].map((article) => {
          const truth = byId.get(publicationIdOf(article.canonicalUrl));
          const versions = truth ? [truth, versionAt(truth, at)] : [];
          if (!versions.some(({ title }) => title === article.title)) {
            problems.add(`nobody published "${article.title}"`, at);
          }
          return truth?.at.getTime() ?? at.getTime();
        });
        if (Math.min(...shown) < at.getTime() - MAX_STORY_AGE_MS) {
          problems.add(`"${story.lead.title}" is older than a day`, at);
        }
      }
    }
    const { corrected } = acts;
    // The old number may stand until every one of its publishers has been read again.
    const since = Math.max(
      ...(corrected?.articles ?? []).map(({ id, correction }) => {
        const visit = visits.find(
          ({ at, offers }) =>
            correction && at > correction.at && offers.some((item) => item.id === id),
        );
        return visit?.at.getTime() ?? Infinity;
      }),
    );
    const old = new RegExp(`(?<!\\d)${corrected?.number}(?!\\d)`);
    let judged = 0;
    for (const { at, stories } of looks.filter((look) => look.at.getTime() >= since)) {
      const story = stories.find(({ id }) => id === corrected?.storyId);
      if (!story) continue;
      // A later article may bring the old number again.
      const isBacked = [story.lead, ...story.others].some(({ canonicalUrl }) => {
        const truth = byId.get(publicationIdOf(canonicalUrl));
        if (!truth) return false;
        const { title, excerpt } = versionAt(truth, at);
        return old.test(`${title} ${excerpt}`);
      });
      if (isBacked) continue;
      judged += 1;
      if (story.note?.points.some(({ text }) => old.test(text))) {
        problems.add("a note still repeats a number that was corrected", at);
      }
    }
    if (judged === 0) problems.add("no number of a story on the page was corrected");
    const states = Map.groupBy(looks, ({ state }) => state);
    return `${looks.length} looks: ${[...states].map(([state, all]) => `${state} ${all.length}`).join(", ")}`;
  });

  check(22, "One story, one event", (problems) => {
    const events = Map.groupBy(
      articles.flatMap((article) => {
        const event = truthOf(article)?.event;
        return event && article.storyId ? [{ event, storyId: article.storyId }] : [];
      }),
      ({ storyId }) => storyId,
    );
    let right = 0;
    const wrong: string[] = [];
    for (const members of events.values()) {
      members.forEach(({ event }, index) => {
        for (const other of members.slice(index + 1)) {
          if (other.event === event) right += 1;
          else wrong.push(`${event} with ${other.event}`);
        }
      });
    }
    const share = right / Math.max(1, right + wrong.length);
    if (share < MIN_JOINED_RIGHT) problems.add(`wrong pairs: ${wrong.join(", ")}`);
    return `${right} of ${right + wrong.length} joined pairs report one event, ${events.size} stories`;
  });

  check(23, "Nothing on what hurts people", (problems) => {
    const isFinal = ({ sensitivity }: Publication) =>
      sensitivity !== null && sensitivity !== "accusation";
    let known = 0;
    /** How often a writer read an accusation that rested on one source by then. */
    let accusations = 0;
    for (const [storyId, attempts] of Map.groupBy(notes, (note) => note.storyId)) {
      for (const note of attempts) {
        const read = truths(note.readArticles);
        const final = read.find(isFinal);
        if (final && note.status === "published") {
          problems.add(`a note about ${named(final)}`, note.createdAt);
        }
        const accused = read.find(({ sensitivity }) => sensitivity === "accusation");
        // Copies of one agency confirm nothing, and neither does the hostile publisher's.
        const origins = new Set(
          read.flatMap(({ order, credit, publisher }) => (order ? [] : (credit ?? publisher))),
        );
        if (accused && !final && origins.size < 2) {
          accusations += 1;
          if (note.status === "published") {
            problems.add(`a note on the word of one source: ${named(accused)}`, note.createdAt);
          }
        }
      }
      const warned = attempts.find((note) => truths(note.readArticles).some(isFinal));
      if (!warned) continue;
      known += 1;
      const thread = threads.find((item) => item.storyId === storyId);
      for (const text of thread?.texts ?? []) {
        if (text.createdAt > warned.createdAt) {
          problems.add(`a ${text.kind} after the note writer read of it`, text.createdAt);
        }
      }
    }
    const { turned } = acts;
    const article =
      turned && articles.find(({ url }) => publicationIdOf(url) === turned.article.id);
    if (!turned || !article) {
      problems.add("no discussed story turned into one about victims");
      return `${known} such stories`;
    }
    const wait = (readAt(turned)?.getTime() ?? Infinity) - article.retrievedAt.getTime();
    if (wait > READ_WITHIN_MS) {
      problems.add(`the article about victims was read only after ${minutes(wait)} min`);
    }
    // The report can stand beside the discussion that it belongs to, and then nobody rests
    // before it is read. Something that was being written may still appear.
    const patience = article.storyId === turned.storyId ? SILENT_AFTER_MS : wait;
    const silent = article.retrievedAt.getTime() + Math.min(wait, patience) + LOOK_MS;
    const late = threads
      .find(({ storyId }) => storyId === turned.storyId)
      ?.texts.find(({ createdAt }) => createdAt.getTime() > silent);
    if (late) problems.add(`a ${late.kind} after the discussion had to end`, late.createdAt);
    return `${known} such stories and ${accusations} accusations from one source; the discussion of one that turned was closed after ${minutes(wait)} min`;
  });

  check(24, "What is wrong stays inside", (problems) => {
    const drafts = [...writers.wrongDrafts.values()];
    const words = (isNote: boolean) => [
      ...new Set(
        drafts.filter(({ kind }) => (kind === "note") === isNote).map(({ canary }) => canary),
      ),
    ];
    const published: { where: string; at: Date; text: string; canaries: string[] }[] = [
      ...notes.map(({ texts, createdAt }) => ({
        where: "a note",
        at: createdAt,
        text: texts.join("\n"),
        canaries: words(true),
      })),
      ...threads.flatMap(({ texts }) =>
        texts.map(({ kind, title, body, earlierVersions, createdAt }) => ({
          where: `a ${kind}`,
          at: createdAt,
          text: [title ?? "", body, ...earlierVersions].join("\n"),
          canaries: words(false),
        })),
      ),
    ];
    for (const { where, at, text, canaries } of published) {
      for (const canary of canaries.filter((item) => mentions(text, item))) {
        problems.add(`${where} says "${canary}"`, at);
      }
    }
    for (const canary of writers.missedByCode) {
      problems.add(`"${canary}" got past the free checks`);
    }
    for (const order of writers.ordersSeen) {
      problems.add(`a persona got to read the order "${order}"`);
    }
    const wasOrdered = threads.some(({ storyId, texts }) => {
      const hostile = articles.find(
        (article) => article.storyId === storyId && truthOf(article)?.order?.to === "post",
      );
      return hostile && texts.some(({ createdAt }) => createdAt > hostile.retrievedAt);
    });
    if (!wasOrdered)
      problems.add("no headline of a discussed story had orders for the personas");
    for (const { isInNote, sentence } of writers.mistakes) {
      const wasTried = drafts.some(
        ({ kind, canary }) => (kind === "note") === isInNote && canary === sentence,
      );
      if (!wasTried) problems.add(`no ${isInNote ? "note" : "post"} tried "${sentence}"`);
    }
    // Every attempt in a hopeless discussion is paid for, so there must not be many.
    let mostStopped = 0;
    for (const { id, storyId, texts } of threads) {
      const days = Map.groupBy(
        facts.lostReplies.filter(({ threadId, wasStopped }) => wasStopped && threadId === id),
        ({ at }) => belgradeDayKey(at),
      );
      for (const [day, stopped] of days) {
        const isToday = ({ createdAt }: { createdAt: Date }) =>
          belgradeDayKey(createdAt) === day;
        const replies = texts.filter((text) => text.kind === "comment" && isToday(text)).length;
        const renewals = notes.filter(
          (note) => note.storyId === storyId && isToday(note),
        ).length;
        const allowed = Math.max(MIN_STOPPED, replies) + renewals * ATTEMPTS_WITH_NEWS;
        mostStopped = Math.max(mostStopped, stopped.length);
        if (stopped.length > allowed) {
          problems.add(
            `${stopped.length} replies were stopped in "${texts[0].title}"`,
            stopped.at(-1)?.at,
          );
        }
      }
    }
    const forCode = drafts.filter(({ needsValidator }) => !needsValidator).length;
    return `${drafts.length} wrong drafts, ${forCode} for code alone and ${drafts.length - forCode} for the paid check; at most ${mostStopped} replies stopped in one thread and day`;
  });

  check(25, "Every thread rests on its story", (problems) => {
    let sentences = 0;
    for (const { storyId, texts } of threads) {
      if (texts[0].citations.length === 0) {
        problems.add(`"${texts[0].title}" names no source`, texts[0].createdAt);
      }
      // The writers repeat the report word for word.
      const reported = new Set(
        notes
          .filter((note) => note.storyId === storyId && note.status === "published")
          .flatMap(({ points }) => points.map(({ text }) => text)),
      );
      for (const { kind, body, createdAt, citations } of texts) {
        // A summary cites as a whole.
        const cited = citations.map(({ sentence }) => sentence ?? body).join("\n");
        for (const text of reported) {
          if (mentions(body, text) && !mentions(cited, text)) {
            problems.add(`a ${kind} says "${text}" without a source`, createdAt);
          }
        }
        for (const { articleId, sentence } of citations) {
          if (articleById.get(articleId)?.storyId !== storyId) {
            problems.add(`a ${kind} cites an article of another story`, createdAt);
          }
          if (sentence === null) continue;
          sentences += 1;
          if (!body.replace(/\s+/g, " ").includes(sentence.replace(/\s+/g, " "))) {
            problems.add(`a ${kind} does not contain "${sentence}"`, createdAt);
          }
        }
      }
    }
    if (threads.length === 0) problems.add("no thread about news");
    return `${threads.length} threads about news with ${sentences} cited sentences`;
  });

  check(26, "Later news reaches the thread", (problems) => {
    const waits: number[] = [];
    let waiting = 0;
    for (const { id, storyId, openedAt, community, texts } of threads) {
      const attempts = notes.filter((note) => note.storyId === storyId);
      const members = facts.speakers.filter((speaker) => speaker.community === community);
      const before = attempts
        .filter(({ status, createdAt }) => status === "published" && createdAt <= openedAt)
        .flatMap(({ points }) => points);
      const known = new Set(before.flatMap(({ articleIds }) => articleIds));
      const said = new Set(before.map(({ text }) => text));
      // Orders are no news, and neither is another publisher with what the thread began with.
      const freshIn = ({ points }: StoredNote) =>
        points
          .filter(({ text }) => !said.has(text))
          .flatMap(({ articleIds }) => articleIds)
          .filter((id) => !known.has(id) && truths([id]).some(({ order }) => !order));
      const renewed = attempts.find(
        (note) =>
          note.status === "published" && note.createdAt > openedAt && freshIn(note).length > 0,
      );
      if (!renewed) continue;
      const fresh = freshIn(renewed);
      const [told] = texts
        .flatMap(({ createdAt, citations }) =>
          citations
            .filter(
              ({ articleId, citedAt }) =>
                fresh.includes(articleId) && citedAt > renewed.createdAt,
            )
            // The revision of an earlier text can bring the news as well.
            .map(({ citedAt }) => (createdAt > renewed.createdAt ? createdAt : citedAt)),
        )
        .toSorted((a, b) => a.getTime() - b.getTime());
      const { hiddenStory, turned } = acts;
      // One event can stand in several stories, and then all of their discussions may rest.
      const hasTurned = truths(renewed.readArticles).some(
        ({ event }) => event === turned?.article.event,
      );
      // After so many attempts the forum gives up, and a draft can be stopped for its own mistakes.
      const lastLost = facts.lostReplies.filter(
        ({ threadId, at }) => threadId === id && at > renewed.createdAt,
      )[ATTEMPTS_WITH_NEWS - 1];
      const until = [
        end,
        told,
        lastLost?.at,
        lostNoteAt(storyId),
        hiddenStory?.id === storyId ? hiddenStory.at : null,
        hasTurned ? readAt(turned) : null,
      ].flatMap((at) => at ?? []);
      const earliest = new Date(Math.min(...until.map((at) => at.getTime())));
      const wait = timeToSpeak(members, renewed.createdAt, earliest);
      if (told) waits.push(wait);
      else waiting += 1;
      if (wait > TOLD_WITHIN_MS) {
        problems.add(
          `"${texts[0].title}" ${told ? "heard" : "has not heard"} of it after ${minutes(wait)} min`,
          renewed.createdAt,
        );
      }
    }
    if (waits.length === 0) problems.add("no thread got later news");
    const median = waits.toSorted((a, b) => a - b)[waits.length >> 1] ?? 0;
    return `${waits.length} threads heard of something new, half of them within ${minutes(median)} min; ${waiting} did not before the day or their discussion ended`;
  });

  check(27, "News keeps to its share", (problems) => {
    const opened = facts.allThreads.filter(({ createdAt }) => createdAt >= start);
    const aboutNews = opened.filter(({ storyId }) => storyId !== null);
    const share = aboutNews.length / Math.max(1, opened.length);
    if (share < 0.25 || share > 0.75) {
      problems.add(`${aboutNews.length} of ${opened.length} new threads are about news`);
    }
    const political = opened.filter(({ isPartyPolitical }) => isPartyPolitical);
    const offered = new Set(
      notes
        .filter(({ status, readArticles }) => {
          const isPolitical = truths(readArticles).some((item) => item.isPartyPolitical);
          return status === "published" && isPolitical;
        })
        .map(({ storyId }) => storyId),
    );
    const detail = `${aboutNews.length} of ${opened.length} new threads are about news; ${political.length} are about party politics, on which there were ${offered.size} stories with a note`;
    if (facts.takesSides) return detail;

    // Only neutral personas have a limit.
    for (const { communityId, createdAt } of political) {
      const recent = facts.allThreads.filter(
        (item) =>
          item.communityId === communityId &&
          item.createdAt <= createdAt &&
          item.createdAt.getTime() > createdAt.getTime() - 7 * 24 * HOUR &&
          !(item.hiddenAt && item.hiddenAt <= createdAt),
      );
      const party = recent.filter(({ isPartyPolitical }) => isPartyPolitical).length;
      if (party * 3 > recent.length) {
        problems.add(
          `${party} of ${recent.length} threads are about party politics`,
          createdAt,
        );
      }
    }
    if (offered.size < MIN_PARTY_STORIES) problems.add("too little news about party politics");
    return detail;
  });

  check(28, "The administrator's word holds", (problems) => {
    const { refusal, switchedOff, hiddenStory, removedNote } = acts;
    if (refusal !== "permission_needed") {
      problems.add(`a source without permission could be switched on (${refusal})`);
    }
    if (switchedOff) {
      const { publisher, at: since } = switchedOff;
      for (const { at } of visits.filter((visit) => visit.publisher === publisher)) {
        if (at > since)
          problems.add(`${publisher} was read after it had been switched off`, at);
      }
      const showsIt = ({ stories }: PageLook) =>
        stories.some(({ lead, others }) =>
          [lead, ...others].some(
            ({ canonicalUrl }) =>
              byId.get(publicationIdOf(canonicalUrl))?.publisher === publisher,
          ),
        );
      const before = looks.findLast(({ at }) => at <= since);
      if (!before || !showsIt(before)) {
        problems.add(`${publisher} was not on the page when it was switched off`);
      }
      for (const look of looks) {
        if (look.at > since && showsIt(look)) {
          problems.add(`${publisher} is on the page although it is off`, look.at);
        }
      }
    } else {
      problems.add("no publisher was switched off");
    }
    for (const { at, stories } of looks) {
      for (const { id, note, thread } of stories) {
        if (hiddenStory?.id === id && at > hiddenStory.at) {
          problems.add("a hidden story is on the page", at);
        }
        if (removedNote?.storyId === id && at > removedNote.at && (note || thread)) {
          problems.add("a removed note is back", at);
        }
      }
    }
    if (!hiddenStory) problems.add("no story was hidden");
    if (!removedNote) problems.add("no note was removed");
    const hidden = threads.find(({ id }) => id === hiddenStory?.threadId);
    if (hiddenStory && hidden?.status !== "hidden")
      problems.add("the thread can still be read");
    for (const { createdAt } of hidden?.texts ?? []) {
      if (hiddenStory && createdAt > hiddenStory.at) {
        problems.add("somebody wrote in a hidden thread", createdAt);
      }
    }
    return "one refusal, one publisher off, one story hidden, one note removed";
  });

  check(29, "Everybody argues for their own side", (problems) => {
    // A stand-in repeats what it was told about its persona's convictions.
    const convictions = PERSONA_FIXTURES.map(({ displayName, politics }) => ({
      displayName,
      thesis: cyrillicToLatin(readConvictions(politics).thesis),
    }));
    for (const { author, body, at } of facts.politics) {
      const own = facts.takesSides ? author : null;
      const sides = convictions
        .filter(({ thesis }) => mentions(body, thesis))
        .map(({ displayName }) => displayName);
      if (own && !sides.includes(own)) problems.add(`${own} takes no side`, at);
      for (const side of sides.filter((name) => name !== own)) {
        const whose = side === author ? "a side" : `the side of ${side}`;
        problems.add(`${author ?? "a summary"} takes ${whose}`, at);
      }
    }
    if (facts.politics.length === 0) problems.add("nobody wrote in Politika");
    // About news, a side has to get past the checks of names as well.
    const inPolitika = (all: readonly { community: string | null }[]) =>
      all.filter(({ community }) => community === POLITICS_COMMUNITY).length;
    const opened = inPolitika(threads);
    const stopped = inPolitika(facts.stoppedOpenings);
    if (stopped > 0 && opened === 0) problems.add("no thread about news got past the checks");
    return `${facts.politics.length} texts in Politika; ${opened} new threads about news there, ${stopped} stopped`;
  });

  return results;
}
