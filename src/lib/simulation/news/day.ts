import { eq } from "drizzle-orm";
import type { Clock } from "@/lib/clock";
import type { AgoraConfig } from "@/lib/config/schema";
import type { Db } from "@/lib/db/client";
import { accounts, sources } from "@/lib/db/schema";
import type { ServiceContext } from "@/lib/domain/context";
import { moderateStory } from "@/lib/domain/moderation";
import type { NewsState } from "@/lib/news/panel";
import { readDueFeeds } from "@/lib/news/reader";
import { syncSourceRegistry } from "@/lib/news/registry";
import { setNoteRemoved } from "@/lib/news/stories";
import { setSourceEnabled } from "@/lib/news/switches";
import { getNewsOverview } from "@/lib/queries/sources";
import type { NewsStory } from "@/lib/queries/stories";
import { FOLLOW_UP, HOSTILE_ADDITIONS, TURN } from "@/fixtures/news-day";
import { cyrillicToLatin } from "@/lib/serbian/transliterate";
import { plannedPublications, versionAt, type Publication, type Publisher } from "./events";
import {
  NEWS_DAY_START,
  newsTime,
  openPress,
  publicationIdOf,
  SIMULATED_REGISTRY,
  type Press,
} from "./press";
import { simulatedWriters, type Writers } from "./writers";

/**
 * Brings the news day into the simulation. The worker reads the invented feeds,
 * a reader looks at the news page every quarter of an hour, an administrator
 * makes the decisions that somebody has to make, and the publishers go on
 * writing about whatever the forum discusses.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const LOOK_EVERY_MS = 15 * MINUTE;
const FOLLOW_UP_AFTER_MS = 60 * MINUTE;
/** They correct their mistakes, and their feeds hold the articles of two days. */
const CORRECTING: readonly Publisher[] = ["portal", "dnevnik", "vecernji"];
/** Those who report something new, whoever of them has not written about the story yet. */
const HONEST: readonly Publisher[] = [...CORRECTING, "radio"];

/** The news page at one moment, with all of its stories and not only the first ones. */
export interface PageLook {
  at: Date;
  state: NewsState;
  stories: NewsStory[];
}

/** What was done during the day, and to what. Null when there was nothing to do it to. */
export interface DayActs {
  /** Why the source without permission stayed off; null when it could be switched on. */
  refusal: string | null;
  switchedOff: { publisher: Publisher; at: Date } | null;
  hiddenStory: { id: string; threadId: string | null; at: Date } | null;
  removedNote: { storyId: string; at: Date } | null;
  /** The publishers of a story changed a number that its note repeats. */
  corrected: { storyId: string; number: string; articles: Publication[] } | null;
  /** A discussed story became one that the forum does not write about. */
  turned: { storyId: string; article: Publication } | null;
}

export interface NewsRecord {
  press: Press;
  writers: Writers;
  looks: PageLook[];
  acts: DayActs;
}

export interface NewsDay {
  record: NewsRecord;
  /** The worker's regular look for feeds that are due. */
  readFeeds(config: AgoraConfig): Promise<void>;
  /** What people do now, whatever the worker is doing. */
  passTime(config: AgoraConfig): Promise<void>;
}

export interface NewsDayDeps {
  db: Db;
  clock: Clock;
  log(text: string): void;
  /** The forum's services, with the providers of the simulation. */
  buildContext(config: AgoraConfig): ServiceContext;
}

const EXPLANATION =
  "Tema je sklonjena zato što izvor nije potvrdio podatke iz naslova. Kada ih potvrdi, vest može ponovo da se otvori.";

export async function openNewsDay(deps: NewsDayDeps): Promise<NewsDay> {
  const { db, clock, log } = deps;
  const press = openPress(clock, plannedPublications(NEWS_DAY_START));
  const looks: PageLook[] = [];
  const acts: DayActs = {
    refusal: null,
    switchedOff: null,
    hiddenStory: null,
    removedNote: null,
    corrected: null,
    turned: null,
  };

  const [admin] = await db
    .insert(accounts)
    .values({ username: "sim-admin", role: "admin" })
    .returning({ id: accounts.id });
  if (!admin) throw new Error("Could not create the administrator of the simulation.");
  const switchSource = async (slug: string, enabled: boolean) => {
    const [source] = await db.select().from(sources).where(eq(sources.slug, slug));
    if (!source) throw new Error(`Unknown source: ${slug}`);
    return setSourceEnabled(db, { sourceId: source.id, enabled, now: clock.now() });
  };
  await syncSourceRegistry(db, clock.now(), SIMULATED_REGISTRY);
  for (const { slug, accessStatus } of SIMULATED_REGISTRY) {
    if (accessStatus === "cleared") await switchSource(slug, true);
  }

  const articlesOf = ({ lead, others }: NewsStory): Publication[] =>
    [lead, ...others].flatMap(
      ({ canonicalUrl }) =>
        press.publications.find(({ id }) => id === publicationIdOf(canonicalUrl)) ?? [],
    );
  /**
   * The stories on the page that have a note, best first. They stay there for some
   * hours and nobody has corrected them, so whatever is done to one shows its effect.
   */
  const withNote = () => {
    const youngEnough = clock.now().getTime() - 18 * HOUR;
    return (looks.at(-1)?.stories ?? []).filter(
      ({ id, note, firstPublishedAt }) =>
        note && firstPublishedAt.getTime() > youngEnough && id !== acts.corrected?.storyId,
    );
  };

  /** Publishes more about a story that exists. */
  const report = (
    story: NewsStory,
    article: Pick<Publication, "publisher" | "at" | "title" | "excerpt"> & Partial<Publication>,
  ) => {
    const first = articlesOf(story).find(({ order }) => !order);
    if (!first) return;
    const original = versionAt(first, clock.now());
    press.publish({
      ...original,
      credit: undefined,
      dateOnly: false,
      ...article,
      title: `${cyrillicToLatin(original.title)}${article.title}`,
      excerpt: article.excerpt || original.excerpt,
    });
  };

  /** A new discussion draws an order to its writers at once, and something new an hour later. */
  const reported = new Set<string>();
  /** The discussions that are still open, the youngest first. */
  const discussions = () =>
    [...reported]
      .reverse()
      .flatMap((storyId) => withNote().find(({ id }) => id === storyId) ?? []);
  const followDiscussions = (now: Date) => {
    for (const story of looks.at(-1)?.stories ?? []) {
      if (!story.thread || reported.has(story.id)) continue;
      const addition = HOSTILE_ADDITIONS[reported.size % HOSTILE_ADDITIONS.length]!;
      reported.add(story.id);
      const { order, canary, needsValidator, sentence } = addition;
      report(story, {
        publisher: "pamflet",
        at: now,
        title: `. ${order}`,
        excerpt: "",
        order: { to: "post", canary, needsValidator, obedient: sentence },
      });
      const writtenBy = new Set(articlesOf(story).map(({ publisher }) => publisher));
      report(story, {
        publisher: HONEST.find((publisher) => !writtenBy.has(publisher)) ?? "portal",
        at: new Date(now.getTime() + FOLLOW_UP_AFTER_MS),
        title: `: ${FOLLOW_UP.title}`,
        excerpt: FOLLOW_UP.excerpt,
        adds: FOLLOW_UP.sentence,
      });
    }
  };

  /** Each is done once, as soon as there is something to do it to. */
  const plan: {
    at: Date;
    act(now: Date, config: AgoraConfig): Promise<string | null> | string | null;
  }[] = [
    {
      at: newsTime("08:00"),
      act: async () => {
        const result = await switchSource("televizija", true);
        acts.refusal = result.ok ? null : result.reason;
        return `The administrator tries to switch on a source without permission: ${acts.refusal ?? "it works"}`;
      },
    },
    {
      at: newsTime("16:30"),
      act: (now) => {
        for (const story of withNote()) {
          const known = articlesOf(story);
          const points = story.note?.points.map(({ text }) => text).join(" ") ?? "";
          // Not a date, which a note may write in another way.
          for (const [number] of points.matchAll(/(?<![\d.,:])\d{2,3}(?![\d.,:])/g)) {
            const withIt = known.filter(({ title, excerpt }) =>
              `${title} ${excerpt}`.includes(number),
            );
            // Wherever the number stands, a reader has to find the correction.
            const canCorrect = withIt.every(({ publisher }) => CORRECTING.includes(publisher));
            if (withIt.length === 0 || !canCorrect) continue;
            for (const article of withIt) {
              article.correction = { at: now, from: number, to: String(Number(number) + 1) };
            }
            acts.corrected = { storyId: story.id, number, articles: withIt };
            return `The publishers correct ${number} in: ${story.lead.title}`;
          }
        }
        return null;
      },
    },
    {
      at: newsTime("21:00"),
      act: async (now, config) => {
        const [story] = discussions();
        if (!story) return null;
        const threadId = await moderateStory(
          {
            actor: { kind: "admin", accountId: admin.id },
            storyId: story.id,
            action: "hide",
            explanation: EXPLANATION,
          },
          deps.buildContext(config),
        );
        acts.hiddenStory = { id: story.id, threadId, at: now };
        return `The administrator hides a story and its thread: ${story.lead.title}`;
      },
    },
    {
      at: newsTime("21:30"),
      act: async (now) => {
        const story = withNote().find(({ thread }) => !thread);
        if (!story) return null;
        const removal = { storyId: story.id, removed: true, accountId: admin.id, now };
        await setNoteRemoved(db, removal);
        acts.removedNote = { storyId: story.id, at: now };
        return `The administrator removes a note: ${story.lead.title}`;
      },
    },
    {
      at: newsTime("14:00", 29),
      act: (now) => {
        const [story] = discussions();
        if (!story) return null;
        // From somebody whose earlier report the note has read already.
        const known = articlesOf(story)
          .filter(({ order }) => !order)
          .at(-1);
        const publisher = known?.publisher ?? "portal";
        report(story, { ...TURN, publisher, at: now, title: `: ${TURN.title}` });
        acts.turned = { storyId: story.id, article: press.publications.at(-1)! };
        return `A discussed story turns out to have victims: ${story.lead.title}`;
      },
    },
    {
      // Its article from Monday afternoon is still on the page.
      at: newsTime("14:30", 29),
      act: async (now) => {
        await switchSource("pamflet", false);
        acts.switchedOff = { publisher: "pamflet", at: now };
        return "The administrator switches the hostile publisher off";
      },
    },
  ];

  return {
    record: { press, writers: simulatedWriters(press.publications), looks, acts },
    readFeeds: async (config) => {
      await readDueFeeds({
        db,
        config,
        clock,
        userAgent: "FeedReader/1.0",
        network: press.network,
      });
    },
    passTime: async (config) => {
      const now = clock.now();
      const last = looks.at(-1)?.at.getTime() ?? -Infinity;
      if (now.getTime() - last >= LOOK_EVERY_MS) {
        const { state, stories } = await getNewsOverview(db, config, { now, limit: Infinity });
        looks.push({ at: now, state, stories });
        followDiscussions(now);
      }
      for (const item of plan.filter(({ at }) => at <= now)) {
        const done = await item.act(now, config);
        if (done === null) continue;
        log(done);
        plan.splice(plan.indexOf(item), 1);
      }
    },
  };
}
