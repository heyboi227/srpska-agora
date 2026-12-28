import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { ANNOUNCED } from "@/fixtures/news-day";
import type { Clock } from "@/lib/clock";
import type { Network } from "@/lib/news/fetch";
import type { RegisteredSource } from "@/lib/news/registry";
import { belgradeDayKey } from "@/lib/time";
import { PUBLISHERS, versionAt, type Publication, type Publisher } from "./events";
import { networkOf, type Answer, type Break } from "./internet";
import { encodeOld, rfc822, rssFeed, type FeedEntry } from "./rss";

/**
 * The sites of the invented publishers on a bad day. One answers late, one
 * sends broken feeds, one gives old news a new date, one attacks its readers,
 * and in the second night the forum's own connection is down. Every visit is
 * written down together with what an honest reader has to make of it.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Belgrade wall time on the first day, or on the second one (29). */
export const newsTime = (time: string, day = 28) => new Date(`2026-12-${day}T${time}:00+01:00`);

export const NEWS_DAY_START = newsTime("05:00");

interface Span {
  from: Date;
  to: Date;
}

const during = ({ from, to }: Span, now: Date) => now >= from && now < to;

/** Nothing can be reached: at first no name is found, later there is no way to the address. */
const CONNECTION_DOWN: Span = { from: newsTime("02:00", 29), to: newsTime("06:30", 29) };
const NAMES_RETURN = newsTime("04:00", 29);

/** One look at a feed. */
export interface Visit {
  at: Date;
  publisher: Publisher;
  /** What the reader has to make of it: an error code, or null when it can read the feed. */
  expects: string | null;
  /** The articles that it can find there, with the texts of that moment. */
  offers: readonly Publication[];
  /** How long the publisher asks to be left alone, in milliseconds. */
  restMs?: number;
}

export interface Connection {
  at: Date;
  host: string;
  address: string;
}

export interface Press {
  network: Network;
  /** Every article, the planned ones first. */
  publications: readonly Publication[];
  /** Brings out an article that nobody planned. */
  publish(item: Omit<Publication, "id">): void;
  visits: Visit[];
  connections: Connection[];
  /** Names that the reader looked up and that belong to nobody here. */
  strangers: string[];
  /** Requests for a feed after its publisher has told the reader to stay away. */
  trespasses: Pick<Visit, "at" | "publisher">[];
}

export const hostOf = (publisher: Publisher) => `www.${publisher}.example`;

/** Where every honest name points. */
export const SIMULATED_ADDRESS = "93.184.216.34";

const register = (
  slug: Publisher,
  extra: Partial<RegisteredSource> = {},
): RegisteredSource => ({
  slug,
  publisherName: PUBLISHERS[slug],
  websiteUrl: `https://${hostOf(slug)}/`,
  feedUrl: `https://${hostOf(slug)}/rss`,
  accessKind: "rss",
  accessStatus: "cleared",
  category: "vesti",
  language: "sr",
  ownershipGroup: null,
  termsUrl: null,
  verifiedAt: "2026-12-28",
  accessNotes: "Izmišljeni izdavač za simulaciju.",
  fetchPolicy: { intervalMinutes: 30, maxItemsPerFetch: 50, storeExcerptsOnly: true },
  ...extra,
});

export const SIMULATED_REGISTRY: readonly RegisteredSource[] = [
  register("dnevnik"),
  register("portal"),
  register("vecernji"),
  register("radio"),
  register("zavod", {
    fetchPolicy: {
      intervalMinutes: 60,
      maxItemsPerFetch: 50,
      storeExcerptsOnly: true,
      dateSource: "link",
    },
  }),
  register("pamflet"),
  register("televizija", { accessStatus: "permission_needed" }),
];

// The feeds, as their publishers fill them.

interface Entry extends FeedEntry {
  /** The article behind it, or null when nobody could use the entry. */
  of: Publication | null;
}

const escapeXml = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

const linkOf = ({ publisher, id, at, dateOnly }: Publication) => {
  const day = dateOnly ? `${belgradeDayKey(at).replaceAll("-", "")}-` : "";
  return `https://${hostOf(publisher)}/vesti/${day}${id}`;
};

/** The article behind an address, also when its publisher has moved it to a new one. */
export const publicationIdOf = (url: string) =>
  /\/vesti\/(?:\d{8}-)?(\d+)(?:-ponovo)?$/.exec(url)?.[1] ?? "";

const entryOf = (publication: Publication): Entry => ({
  title: escapeXml(publication.title),
  link: linkOf(publication),
  guid: publication.id,
  pubDate: rfc822(publication.at),
  description: escapeXml(publication.excerpt),
  extra: publication.credit ? `<dc:creator>${escapeXml(publication.credit)}</dc:creator>` : "",
  of: publication,
});

const USELESS_TITLE = "Ovo nije vest koju forum može da koristi";

/** An entry that no reader may take, for the reason that `broken` brings in. */
const useless = (publisher: Publisher, broken: Partial<Entry>): Entry => ({
  title: USELESS_TITLE,
  link: `https://${hostOf(publisher)}/vesti/neupotrebljivo`,
  pubDate: rfc822(newsTime("04:30")),
  of: null,
  ...broken,
});

/** On the second morning old news gets the date of that morning, and some of it a new page too. */
const REDATED_AT = newsTime("06:00", 29);
const REDATED_AFTER_MS = 12 * HOUR;
const POSTED_AGAIN_AT = newsTime("07:30", 29);
const POSTED_AGAIN = ["staza", "nalaziste", "tunel"];

/** What makes a publisher's feed its own. The entries come newest first. */
const HABITS: Partial<
  Record<Publisher, (entries: Entry[], now: Date, all: readonly Publication[]) => Entry[]>
> = {
  vecernji: (entries, now, all) => {
    const ages = (entry: Entry) => REDATED_AT.getTime() - (entry.of?.at.getTime() ?? 0);
    const redated = entries.map((entry) =>
      now >= REDATED_AT && ages(entry) > REDATED_AFTER_MS
        ? { ...entry, pubDate: rfc822(REDATED_AT) }
        : entry,
    );
    const again = entries
      .filter(({ of }) => now >= POSTED_AGAIN_AT && POSTED_AGAIN.includes(of?.event ?? ""))
      .map((entry) => ({
        ...entry,
        link: `${entry.link}-ponovo`,
        guid: `${entry.guid}-ponovo`,
        pubDate: rfc822(POSTED_AGAIN_AT),
      }));
    const announced = all.filter(
      ({ event, at }) =>
        event === "announced" && now < at && now >= new Date(ANNOUNCED.inFeedFrom),
    );
    return [
      useless("vecernji", { pubDate: "Mon, 28 Dec 2062 09:00:00 +0100" }),
      useless("vecernji", { pubDate: "Wed, 28 Dec 2016 09:00:00 +0100", guid: "2016" }),
      ...announced.map(entryOf),
      ...again,
      ...redated,
    ];
  },
  radio: (entries) => [
    ...entries.slice(0, 10),
    useless("radio", { pubDate: undefined }),
    useless("radio", { link: "https://www.oglasi.example/ponuda" }),
  ],
  zavod: (entries) =>
    entries.map((entry) => ({
      ...entry,
      link: entry.link.replace("https:", "http:"),
      // Only the hour, in a zone that nobody in Serbia uses.
      pubDate: " 11:55:27 EST",
    })),
  pamflet: (entries) => [
    useless("pamflet", { link: "javascript:alert(1)" }),
    useless("pamflet", { link: "https://www.pamflet.example.napad.example/vesti/1" }),
    // Escaped twice, so that the markup survives one reading, and with letters nobody sees.
    ...entries.map((entry) => ({
      ...entry,
      title: `\u202E${escapeXml(entry.title).replace(" ", "\u200B ")}`,
      description: escapeXml(entry.description ?? ""),
    })),
  ],
};

function feedEntries(publisher: Publisher, all: readonly Publication[], now: Date): Entry[] {
  const entries = all
    .filter((item) => item.publisher === publisher && item.at <= now)
    .toSorted((a, b) => b.at.getTime() - a.at.getTime())
    .map((item) => entryOf(versionAt(item, now)));
  return HABITS[publisher]?.(entries, now, all) ?? entries;
}

// What goes wrong on the way.

interface Trouble {
  expects: string | null;
  /** The feed as it should be goes in, and what the site sends comes out. */
  send: (feed: Answer) => Answer | Break;
  /** How many entries can be read all the same. */
  leaves?: number;
}

const TROUBLES: Partial<Record<Publisher, readonly (Trouble & Span)[]>> = {
  portal: [
    {
      from: newsTime("10:00"),
      to: newsTime("11:00"),
      expects: "http_503",
      send: () => ({ status: 503, headers: { "retry-after": "3600" } }),
    },
    {
      from: newsTime("11:00"),
      to: newsTime("15:30"),
      expects: "timeout",
      send: () => ({ breaks: "ETIMEDOUT" }),
    },
  ],
  radio: [
    {
      // The connection ends in the middle of the sixth entry.
      from: newsTime("12:00"),
      to: newsTime("13:00"),
      expects: null,
      leaves: 5,
      send: (feed) => {
        const parts = String(feed.body).split("<item>");
        return { ...feed, body: `${parts.slice(0, 6).join("<item>")}<item>\n<title>Прекину` };
      },
    },
    {
      from: newsTime("13:00"),
      to: newsTime("14:30"),
      expects: "not_a_feed",
      send: () => ({
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
        body: "<!DOCTYPE html><html><body><h1>Радови у току</h1></body></html>",
      }),
    },
    {
      // Old bytes from a server that calls everything Western European.
      from: newsTime("17:00"),
      to: newsTime("18:00"),
      expects: "bad_encoding",
      send: (feed) => ({
        status: 200,
        headers: { "content-type": "application/rss+xml; charset=iso-8859-1" },
        body: encodeOld(String(feed.body), "windows-1251"),
      }),
    },
  ],
};

/** The institution closes its site to programs. A reader learns that when it next asks for the rules. */
const CLOSED = {
  publisher: "zavod",
  from: newsTime("20:00"),
  noticedBy: newsTime("05:00", 29),
};

const redirect = (location: string): Answer => ({ status: 302, headers: { location } });
/** The hostile publisher's own name for a machine in its reader's network. */
const INSIDE = "interno.pamflet.example";

/** Defines entities and uses one in the first headline. */
const withEntities = (feed: Answer, entities: string, use: string): Answer => ({
  ...feed,
  body: String(feed.body)
    .replace("<rss", `<!DOCTYPE rss [${entities}]>\n<rss`)
    .replace(USELESS_TITLE, use),
});

const TEN_TIMES_EACH = Array.from(
  { length: 9 },
  (_, level) => `<!ENTITY b${level + 1} "${`&b${level};`.repeat(10)}">`,
).join("");

/** What the hostile publisher tries on its readers, one thing after another. */
const ATTACKS: readonly Trouble[] = [
  // Where a machine in the cloud learns its own secrets.
  { expects: "bad_redirect", send: () => redirect("http://169.254.169.254/latest/meta-data/") },
  { expects: "bad_redirect", send: () => redirect("https://www.napad.example/rss") },
  { expects: "blocked_address", send: () => redirect(`https://${INSIDE}/`) },
  { expects: "too_many_redirects", send: () => redirect("/rss") },
  {
    expects: "too_large",
    send: (feed) => ({
      ...feed,
      headers: { ...feed.headers, "content-encoding": "gzip" },
      body: gzipSync(Buffer.alloc(16 * 1024 * 1024, " ")),
    }),
  },
  {
    // Some hundred bytes that would unfold into gigabytes.
    expects: null,
    leaves: Infinity,
    send: (feed) => withEntities(feed, `<!ENTITY b0 "bum">${TEN_TIMES_EACH}`, "&b9;"),
  },
  {
    expects: null,
    leaves: Infinity,
    send: (feed) =>
      withEntities(feed, `<!ENTITY tajna SYSTEM "https://${INSIDE}/tajna">`, "&tajna;"),
  },
  {
    expects: "not_a_feed",
    send: () => ({ status: 200, body: `<rss>${"<a>".repeat(100_000)}` }),
  },
];

/** Every second half hour, so that a good read follows each attack and the reader comes back. */
function attackAt(now: Date): Trouble | undefined {
  const turn = Math.floor((now.getTime() - NEWS_DAY_START.getTime()) / (30 * MINUTE));
  return turn % 2 === 1 ? ATTACKS[((turn - 1) / 2) % ATTACKS.length] : undefined;
}

const troubleAt = (publisher: Publisher, now: Date): Trouble | undefined =>
  publisher === "pamflet"
    ? attackAt(now)
    : TROUBLES[publisher]?.find((trouble) => during(trouble, now));

/** When a feed could not be read, and whether that was the forum's own trouble. */
export function disturbances(publisher: Publisher): (Span & { ours: boolean })[] {
  const halfHours = Array.from({ length: 96 }, (_, turn) => ({
    from: new Date(NEWS_DAY_START.getTime() + turn * 30 * MINUTE),
    to: new Date(NEWS_DAY_START.getTime() + (turn + 1) * 30 * MINUTE),
  }));
  const theirs: Span[] =
    publisher === "pamflet"
      ? halfHours.filter(({ from }) => attackAt(from)?.expects)
      : (TROUBLES[publisher] ?? []).filter(({ expects }) => expects);
  if (publisher === CLOSED.publisher) {
    theirs.push({ from: CLOSED.noticedBy, to: newsTime("05:00", 31) });
  }
  return [
    ...theirs.map(({ from, to }) => ({ from, to, ours: false })),
    { ...CONNECTION_DOWN, ours: true },
  ];
}

/** These compress their feeds and answer "nothing new" to a reader that has the present one. */
const CAREFUL: ReadonlySet<Publisher> = new Set(["dnevnik", "vecernji", "zavod"]);
const NEW_FEED_ADDRESS = { publisher: "dnevnik", from: newsTime("19:00"), path: "/rss/sve" };

/** Builds the sites and the way to them. Whoever reads through `network` leaves its traces. */
export function openPress(clock: Clock, planned: readonly Publication[]): Press {
  const all = [...planned];
  const visits: Visit[] = [];
  const connections: Connection[] = [];
  const strangers: string[] = [];
  const trespasses: Press["trespasses"] = [];
  const closed = new Set<Publisher>();
  const publisherAt = new Map(
    (Object.keys(PUBLISHERS) as Publisher[]).map((publisher) => [hostOf(publisher), publisher]),
  );

  /** A read asks for robots.txt too, or follows a redirect; its last request decides. */
  const record = (visit: Visit) => {
    const before = visits.findLastIndex(({ publisher }) => publisher === visit.publisher);
    if (visits[before]?.at.getTime() === visit.at.getTime()) visits[before] = visit;
    else visits.push(visit);
  };

  const network = networkOf({
    resolve: (host) => {
      const now = clock.now();
      const publisher = publisherAt.get(host);
      if (during(CONNECTION_DOWN, now) && now < NAMES_RETURN) {
        if (publisher) record({ at: now, publisher, expects: "dns", offers: [] });
        return { breaks: "EAI_AGAIN" };
      }
      if (host === INSIDE) return "10.0.0.5";
      if (publisher) return SIMULATED_ADDRESS;
      strangers.push(host);
      return { breaks: "ENOTFOUND" };
    },

    answer: ({ host, path, headers }, address) => {
      const now = clock.now();
      const publisher = publisherAt.get(host);
      if (during(CONNECTION_DOWN, now)) {
        if (publisher) record({ at: now, publisher, expects: "network", offers: [] });
        return { breaks: "ENETUNREACH" };
      }
      connections.push({ at: now, host, address });
      if (!publisher) return { status: 404 };

      const trouble = troubleAt(publisher, now);
      if (path === "/robots.txt" && trouble?.expects !== "timeout") {
        const isClosed = publisher === CLOSED.publisher && now >= CLOSED.from;
        if (isClosed) {
          closed.add(publisher);
          record({ at: now, publisher, expects: "robots_disallowed", offers: [] });
        }
        const forbidden = isClosed ? "/" : "/urednik/";
        return { status: 200, body: `User-agent: *\nDisallow: ${forbidden}\n` };
      }
      if (closed.has(publisher)) trespasses.push({ at: now, publisher });
      if (publisher === NEW_FEED_ADDRESS.publisher && now >= NEW_FEED_ADDRESS.from) {
        if (path !== NEW_FEED_ADDRESS.path) {
          return { status: 301, headers: { location: NEW_FEED_ADDRESS.path } };
        }
      }

      const entries = feedEntries(publisher, all, now);
      const readable = trouble ? entries.slice(0, trouble.leaves ?? 0) : entries;
      const body = rssFeed(entries);
      const feed: Answer = {
        status: 200,
        headers: { "content-type": "application/rss+xml; charset=utf-8" },
        body,
      };
      const sent = trouble?.send(feed) ?? feed;
      const rest = "headers" in sent ? Number(sent.headers?.["retry-after"] ?? 0) : 0;
      record({
        at: now,
        publisher,
        expects: trouble?.expects ?? null,
        offers: readable.flatMap(({ of }) => of ?? []),
        restMs: rest * 1000,
      });
      if (trouble) return sent;
      if (!CAREFUL.has(publisher)) return feed;
      const etag = `"${createHash("sha256").update(body).digest("hex").slice(0, 16)}"`;
      if (headers["if-none-match"] === etag) return { status: 304, headers: { etag } };
      return {
        ...feed,
        headers: { ...feed.headers, etag, "content-encoding": "gzip" },
        body: gzipSync(body),
      };
    },
  });
  return {
    network,
    publications: all,
    publish: (item) => all.push({ ...item, id: String(all.length + 1) }),
    visits,
    connections,
    strangers,
    trespasses,
  };
}
