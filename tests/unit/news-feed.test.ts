import { describe, expect, it } from "vitest";
import type { FetchPolicy } from "@/lib/db/schema";
import { parseFeedDate, parseLinkDate } from "@/lib/news/dates";
import { FeedError } from "@/lib/news/errors";
import { describeReasons, explainFeedError } from "@/lib/news/explain";
import { decodeFeed, parseFeed } from "@/lib/news/feed";
import { hashContent, prepareItems } from "@/lib/news/items";
import { newsNotice, newsState, type NewsFacts, type NewsState } from "@/lib/news/panel";
import { SOURCE_REGISTRY } from "@/lib/news/registry";
import { decodeEntities, stripTags, toExcerpt, toPlainText } from "@/lib/news/text";
import { rfc822, rssFeed, type FeedEntry } from "@/lib/simulation/news/rss";
import { ATOM_FEED, CITY_FEED, STATISTICS_FEED, WORDPRESS_FEED } from "../fixtures/feeds";

const NOW = new Date("2026-12-28T09:00:00Z");
const POLICY: FetchPolicy = {
  intervalMinutes: 30,
  maxItemsPerFetch: 50,
  storeExcerptsOnly: true,
};

const prepare = (xml: string, policy: Partial<FetchPolicy> = {}, now = NOW) =>
  prepareItems(parseFeed(xml), {
    websiteUrl: "https://www.vesti.example/",
    policy: { ...POLICY, ...policy },
    now,
  });

const entry = (overrides: Partial<FeedEntry> = {}): FeedEntry => ({
  title: "Otvorena nova biblioteka u Kikindi",
  link: "https://www.vesti.example/kikinda/biblioteka",
  guid: "4001",
  pubDate: "Mon, 28 Dec 2026 08:00:00 +0000",
  description: "Čitaonica radi do 22 sata.",
  ...overrides,
});

function codeOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(FeedError);
    return (error as FeedError).code;
  }
  return "no error";
}

describe("publication dates", () => {
  it.each([
    ["Tue, 22 Dec 2026 12:33:14 +0100", "2026-12-22T11:33:14.000Z"],
    ["22 Dec 2026 12:33:14 GMT", "2026-12-22T12:33:14.000Z"],
    ["Mon, 28 Dec 2026 07:30 +0000", "2026-12-28T07:30:00.000Z"],
    ["uto, 22 Dec 2026 12:33:14 +0100", "2026-12-22T11:33:14.000Z"],
    ["Fri, 25 December 2026 11:55:27 EST", "2026-12-25T16:55:27.000Z"],
    ["Wed, 01 Jul 2026 10:00:00 CEST", "2026-07-01T08:00:00.000Z"],
    // Without a zone the publisher means Belgrade: UTC+1 in winter, UTC+2 in summer.
    ["Mon, 28 Dec 2026 08:00:00", "2026-12-28T07:00:00.000Z"],
    ["2026-07-01T08:00:00", "2026-07-01T06:00:00.000Z"],
    ["2026-12-28T06:00:00+01:00", "2026-12-28T05:00:00.000Z"],
    ["2026-12-28T06:00:00.123Z", "2026-12-28T06:00:00.000Z"],
    ["Thu, 31 Dec 2026 23:59:60 GMT", "2026-12-31T23:59:59.000Z"],
  ])("reads %s", (text, expected) => {
    expect(parseFeedDate(text)).toEqual({ at: new Date(expected), dateOnly: false });
  });

  it("marks a date without a time as a day", () => {
    expect(parseFeedDate("2026-12-28")).toEqual({
      at: new Date("2026-12-27T23:00:00.000Z"),
      dateOnly: true,
    });
  });

  it.each([
    "",
    "   ",
    " 11:55:27 EST",
    "danas",
    "Mon, 31 Feb 2026 08:00:00 GMT",
    "Mon, 28 Foo 2026 08:00:00 GMT",
    "Mon, 28 Dec 2026 25:00:00 GMT",
    "Mon, 28 Dec 2026 08:61:00 GMT",
    "Mon, 28 Dec 26 08:00:00 GMT",
    "Mon, 28 Dec 2026 08:00:00 MARS",
    "Mon, 28 Dec 2026 08:00:00 +9900",
    "Thu, 01 Jan 1970 00:00:00 GMT",
    "2026-13-01",
    "1798444925",
    "x".repeat(5000),
  ])("refuses %s", (text) => {
    expect(parseFeedDate(text)).toBeNull();
  });

  it("reads the day from a link only when the link holds a real one", () => {
    const site = "https://www.vesti.example";
    expect(parseLinkDate(`${site}/vesti/20261225-cene/`)).toEqual({
      at: new Date("2026-12-24T23:00:00.000Z"),
      dateOnly: true,
    });
    expect(parseLinkDate(`${site}/20260701/`)?.at.toISOString()).toBe(
      "2026-06-30T22:00:00.000Z",
    );
    for (const path of [
      "/vesti/cene/",
      "/vesti/20261345-cene/",
      "/v/120261225-x",
      "/?d=20261225",
    ]) {
      expect(parseLinkDate(`${site}${path}`)).toBeNull();
    }
  });
});

describe("text from feeds", () => {
  it("drops markup and separates blocks, but not styled letters", () => {
    expect(toPlainText("<p>Prva.</p><p>Druga <b>K</b>ragujevac<br/>treća</p>")).toBe(
      "Prva. Druga Kragujevac treća",
    );
    expect(toPlainText("Cena <!-- <b>krije</b> --> raste<script>alert('x')</script>.")).toBe(
      "Cena raste .",
    );
    expect(stripTags("5 < 7 i 3 > 2")).toBe("5 < 7 i 3 > 2");
    expect(toPlainText("Kraj <b")).toBe("Kraj");
  });

  it("decodes entities once", () => {
    expect(
      decodeEntities("&#8222;Zlatna&#8220; &amp;quot; &scaron;&ccaron; &#x10D; &nepoznato;"),
    ).toBe("„Zlatna“ &quot; šč č &nepoznato;");
    expect(decodeEntities("&#0; &#xD800; &#1114112;")).toBe("� � �");
    expect(decodeEntities("&uuml;&Eacute;&nbsp;&yuml;")).toBe("üÉ\u00a0ÿ");
  });

  it("reads the numbers of old Windows characters as their authors meant them", () => {
    expect(toPlainText("&#147;Zlatna&#148; \u009auma \u0096 mo\u009ee")).toBe(
      "“Zlatna” šuma – može",
    );
  });

  it("removes hidden and direction-changing characters", () => {
    expect(toPlainText("Na\u200bslov \u202eobrnut\u202c\u0000 tekst\u00ad")).toBe(
      "Naslov obrnut tekst",
    );
    expect(toPlainText("c\u030cas")).toBe("čas");
  });

  it("cuts an excerpt at a word and drops the closing phrases feeds add", () => {
    expect(toExcerpt("<p>Tekst se nastavlja [&#8230;]</p>", 400)).toBe("Tekst se nastavlja");
    expect(
      toExcerpt(
        'Uvod.\n<p>The post <a href="#">Naslov</a> appeared first on <a>Sajt</a>.</p>',
        400,
      ),
    ).toBe("Uvod.");
    const long = toExcerpt("reč ".repeat(300), 400);
    expect(long.length).toBeLessThanOrEqual(400);
    expect(long.endsWith("reč")).toBe(true);
    expect(toExcerpt("a".repeat(900), 400)).toHaveLength(400);
  });

  it("stays fast on hostile markup", () => {
    const started = performance.now();
    for (const hostile of ["<", "<a", "<!--", "&", "&#", "<script>", "< ", "</"]) {
      toPlainText(hostile.repeat(100_000));
    }
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe("text encodings", () => {
  const xml = '<?xml version="1.0" encoding="windows-1250"?><rss>Šabac i Čačak</rss>';
  const windows1250 = Uint8Array.from(xml, (char) => {
    const special: Record<string, number> = { Š: 0x8a, Č: 0xc8, č: 0xe8 };
    return special[char] ?? char.charCodeAt(0);
  });

  it("trusts valid UTF-8 over a wrong header", () => {
    const body = new TextEncoder().encode("<rss>Šabac</rss>");
    expect(decodeFeed(body, "text/xml; charset=ISO-8859-1")).toBe("<rss>Šabac</rss>");
  });

  it("uses the header, then the XML declaration, for older encodings", () => {
    expect(decodeFeed(windows1250, "text/xml; charset=windows-1250")).toContain(
      "Šabac i Čačak",
    );
    expect(decodeFeed(windows1250, "text/xml")).toContain("Šabac i Čačak");
  });

  it("reads UTF-16 with a byte order mark and drops the UTF-8 one", () => {
    const le = Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from("<rss>Niš</rss>", "utf16le"),
    ]);
    expect(decodeFeed(le, null)).toBe("<rss>Niš</rss>");
    expect(decodeFeed(Buffer.from("\ufeff<rss/>", "utf8"), null)).toBe("<rss/>");
  });

  it("refuses bytes it cannot name", () => {
    const body = Uint8Array.of(0x3c, 0x61, 0x3e, 0xe8, 0x9a, 0x20);
    expect(codeOf(() => decodeFeed(body, null))).toBe("bad_encoding");
    expect(codeOf(() => decodeFeed(body, "text/xml; charset=izmisljeno"))).toBe("bad_encoding");
  });
});

describe("feed formats", () => {
  it("reads a city portal and never touches the full text", () => {
    const feed = parseFeed(CITY_FEED);
    expect(feed).toMatchObject({ format: "rss", xmlErrors: 0 });
    expect(JSON.stringify(feed)).not.toContain("TAJNI");
    expect(feed.items[0]).toEqual({
      title: "Novi most kod Varadina otvoren za bicikle",
      link: "https://www.vesti.example/grad/1001/novi-most-kod-varadina",
      guid: "https://www.vesti.example/1001",
      guidIsLink: false,
      published: "Mon, 28 Dec 2026 08:15:00 +0100",
      updated: "",
      description:
        "<p>Biciklisti od jutros mogu da pređu <b>novi most</b>.</p><p>Pešaci čekaju do proleća.</p>",
      creator: "Izmišljena agencija",
      categories: ["Grad", "Saobraćaj"],
    });
    const { items } = prepare(CITY_FEED);
    expect(items[0]).toMatchObject({
      excerpt: "Biciklisti od jutros mogu da pređu novi most. Pešaci čekaju do proleća.",
      originCredit: "Izmišljena agencija",
      publishedAt: new Date("2026-12-28T07:15:00.000Z"),
      publishedDateOnly: false,
    });
  });

  it("reads WordPress with its images, entities, tracking links and closing credit", () => {
    const { items } = prepare(WORDPRESS_FEED);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      title: "Đaci iz Čačka osvojili „Zlatnu bubamaru“ – prvi put",
      canonicalUrl: "https://www.vesti.example/drustvo/djaci-iz-cacka/",
      guid: "https://www.vesti.example/?p=2002",
      excerpt: "Učenici su nagradu dobili u Beogradu",
    });
  });

  it("takes the day from the link when the feed has none", () => {
    const { items, rejected } = prepare(STATISTICS_FEED, { dateSource: "link" });
    expect(rejected).toBe(0);
    expect(items.map((item) => [item.title, item.publishedAt.toISOString()])).toEqual([
      ["Индекси потрошачких цена, новембар 2026.", "2026-12-27T23:00:00.000Z"],
      ["Запосленост, трећи квартал 2026.", "2026-12-26T23:00:00.000Z"],
    ]);
    expect(items[0]).toMatchObject({
      canonicalUrl: "https://www.vesti.example/vesti/20261228-potrosacke-cene/",
      publishedDateOnly: true,
      excerpt: "Цене су у новембру биле у просеку више за 0,3 %.",
    });
    // Without that rule the same feed has no usable date at all.
    expect(prepare(STATISTICS_FEED).reasons).toEqual({ no_date: 2 });
  });

  it("reads Atom: the public link, the author's name, both dates", () => {
    const { items } = prepare(ATOM_FEED);
    expect(items[0]).toMatchObject({
      title: "Voz za Suboticu ide češće",
      canonicalUrl: "https://www.vesti.example/voz-za-suboticu",
      guid: "urn:uuid:3003",
      originCredit: "Petra Probna",
      categories: ["Saobraćaj"],
      publishedAt: new Date("2026-12-28T05:00:00.000Z"),
      updatedAt: new Date("2026-12-28T06:45:00.000Z"),
    });
    expect(JSON.stringify(items)).not.toContain("TAJNI");
  });

  it("reads RSS 1.0 and a guid that is the link", () => {
    const rdf = `<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/">
      <channel rdf:about="https://www.vesti.example/"><title>Dnevnik</title></channel>
      <item rdf:about="https://www.vesti.example/a"><title>Sneg pada na Kopaoniku</title><link>https://www.vesti.example/a</link><dc:date>2026-12-28T07:00:00Z</dc:date></item>
    </rdf:RDF>`;
    expect(prepare(rdf).items[0]).toMatchObject({ title: "Sneg pada na Kopaoniku" });
    const onlyGuid = `<rss version="2.0"><channel><item><title>Sneg pada na Zlataru</title><guid>https://www.vesti.example/b</guid><pubDate>Mon, 28 Dec 2026 07:00:00 GMT</pubDate></item></channel></rss>`;
    expect(prepare(onlyGuid).items[0]?.canonicalUrl).toBe("https://www.vesti.example/b");
  });
});

describe("broken and hostile documents", () => {
  it("refuses what is not a feed", () => {
    for (const text of [
      "",
      "   ",
      "Sajt je u izradi",
      "<!DOCTYPE html><html><body><p>Greška</body></html>",
      '{"items": []}',
      "<svg><script>alert(1)</script></svg>",
    ]) {
      expect(codeOf(() => parseFeed(text))).toBe("not_a_feed");
    }
  });

  it("never expands entities a document defines", () => {
    const laughs = `<?xml version="1.0"?>
      <!DOCTYPE rss [
        <!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">
        <!ENTITY tajna SYSTEM "file:///etc/passwd">
      ]>
      <rss><channel><item><title>Naslov &b; &tajna; kraj</title><link>https://www.vesti.example/a</link></item></channel></rss>`;
    const [item] = parseFeed(laughs).items;
    expect(item?.title).toBe("Naslov &b; &tajna; kraj");
  });

  it("keeps whole items of a feed that breaks off in the middle", () => {
    const xml = rssFeed([
      entry(),
      entry({ link: "https://www.vesti.example/druga", guid: "2" }),
    ]);
    const cut = xml.slice(0, xml.lastIndexOf("<pubDate>") + 12);
    const feed = parseFeed(cut);
    expect(feed.items).toHaveLength(1);
    expect(feed.xmlErrors).toBeGreaterThan(0);
  });

  it("survives stray characters but not a document full of them", () => {
    const stray = rssFeed([
      entry({ title: "Ćevapi & lepinja u Leskovcu", description: "a < b &nbsp; c" }),
    ]);
    const feed = parseFeed(stray);
    expect(feed.xmlErrors).toBeGreaterThan(0);
    expect(prepare(stray).items[0]?.title).toBe("Ćevapi & lepinja u Leskovcu");
    expect(codeOf(() => parseFeed(`<rss>${"&".repeat(5000)}</rss>`))).toBe("not_a_feed");
    expect(codeOf(() => parseFeed(`<rss>${"&nema;".repeat(500)}</rss>`))).toBe("not_a_feed");
  });

  it("loses nothing to a lone ampersand and leaves CDATA links alone", () => {
    const feed = parseFeed(
      rssFeed([
        entry({ link: "https://www.vesti.example/a?x=1&y=2" }),
        entry({ link: "<![CDATA[https://www.vesti.example/b?x=1&y=2]]>", guid: "b" }),
        entry({ link: "https://www.vesti.example/c?x=1&amp;y=2", guid: "c" }),
      ]),
    );
    expect(feed.xmlErrors).toBe(1);
    expect(feed.items.map((item) => item.link)).toEqual([
      "https://www.vesti.example/a?x=1&y=2",
      "https://www.vesti.example/b?x=1&y=2",
      "https://www.vesti.example/c?x=1&y=2",
    ]);
  });

  it("limits depth, item count and field length", () => {
    expect(codeOf(() => parseFeed(`<rss>${"<a>".repeat(200)}`))).toBe("not_a_feed");
    const many = rssFeed(
      Array.from({ length: 700 }, (_, index) =>
        entry({ link: `https://www.vesti.example/${index}`, guid: String(index) }),
      ),
    );
    expect(parseFeed(many).items).toHaveLength(500);
    const long = parseFeed(rssFeed([entry({ description: "reč ".repeat(50_000) })]));
    expect(long.items[0]?.description.length).toBeLessThanOrEqual(20_000);
  });

  it("does not mistake nested titles for the headline", () => {
    const xml = rssFeed([
      entry({
        title: "Pravi naslov iz Pančeva",
        extra:
          "<media:group><title>Naslov slike</title><link>https://evil.example/</link></media:group>",
      }),
    ]);
    expect(parseFeed(xml).items[0]).toMatchObject({
      title: "Pravi naslov iz Pančeva",
      link: "https://www.vesti.example/kikinda/biblioteka",
    });
  });
});

describe("which items are usable", () => {
  it.each([
    ["no_date", { pubDate: "danas" }],
    ["no_date", { pubDate: undefined }],
    ["future_date", { pubDate: "Mon, 28 Dec 2026 09:16:00 +0000" }],
    ["bad_link", { link: "https://drugi-sajt.example/a", guid: "x" }],
    ["bad_link", { link: "", guid: "x" }],
    ["bad_link", { link: "javascript:alert(1)" }],
    ["bad_encoding", { title: "Óãàøåí ïîæàð ó ñêëàäèøòó" }],
    ["bad_encoding", { description: "Most kod KanjiÅ¾e zatvoren je do daljeg." }],
    // One of the two signs of "č" is invisible, and a tidied headline no longer has it.
    ["bad_encoding", { title: "Po\u00c4\u008detak radova na putu" }],
    ["bad_title", { title: "" }],
    ["bad_title", { title: "2026." }],
    ["bad_title", { title: "a".repeat(301) }],
    ["bad_title", { title: "Pokvarena slova \ufffd u naslovu" }],
    ["language", { title: "The government has announced a new tax on the banks" }],
    ["language", { title: "Правительство объявило о новых мерах поддержки жителей" }],
    [
      "language",
      {
        title: "Drivers wait for hours: long queue grows near Horgoš",
        description: "The border police said that the queue was the longest of the year.",
      },
    ],
  ] as const)("counts %s", (reason, change) => {
    const prepared = prepare(
      rssFeed([entry(change), entry({ link: "https://www.vesti.example/b", guid: "b" })]),
    );
    expect(prepared).toMatchObject({ seen: 2, rejected: 1, reasons: { [reason]: 1 } });
    expect(prepared.items).toHaveLength(1);
  });

  it("accepts both scripts, short headlines and a clock that runs a little ahead", () => {
    const { items } = prepare(
      rssFeed([
        entry({ title: "Umro Laza", pubDate: "Mon, 28 Dec 2026 09:10:00 +0000" }),
        entry({ title: "Отворена библиотека у Кикинди", link: "/b", guid: "b" }),
        entry({
          title: "Film „The Last Bridge of the Danube“ otvara festival u Novom Sadu",
          description: "Reditelj kaže da je priča nastala posle razgovora sa meštanima.",
          link: "/c",
          guid: "c",
        }),
      ]),
    );
    expect(items).toHaveLength(3);
  });

  it("lists the newest first, drops repeats and applies the cap to the oldest", () => {
    const at = (minutesAgo: number) => rfc822(new Date(NOW.getTime() - minutesAgo * 60_000));
    const prepared = prepare(
      rssFeed([
        entry({ link: "/stara", guid: "1", pubDate: at(300) }),
        entry({ link: "/nova", guid: "2", pubDate: at(5) }),
        entry({ link: "/srednja", guid: "3", pubDate: at(60) }),
        entry({ link: "/nova?utm_source=x", guid: "9", pubDate: at(5) }),
        entry({ link: "/drugi-link", guid: "3", pubDate: at(60) }),
      ]),
      { maxItemsPerFetch: 2 },
    );
    expect(prepared.items.map((item) => item.canonicalUrl)).toEqual([
      "https://www.vesti.example/nova",
      "https://www.vesti.example/srednja",
    ]);
    expect(prepared).toMatchObject({
      seen: 5,
      skipped: 3,
      reasons: { repeated: 2, over_limit: 1 },
      newestItemAt: new Date(NOW.getTime() - 5 * 60_000),
    });
  });

  it("leaves out paid content and the parts of a feed that are not news", () => {
    const prepared = prepare(
      rssFeed([
        entry(),
        entry({ link: "/a", guid: "a", extra: "<dc:creator>Zakupljen prostor</dc:creator>" }),
        entry({ link: "/b", guid: "b", extra: "<category>ПЛАЋЕНИ САДРЖАЈ</category>" }),
        entry({ link: "/kolumna/petar-proba/most", guid: "c" }),
        entry({ link: "/grad/d", guid: "d", title: "ОСМОСМЕРКА: Зимске радости" }),
        entry({
          link: "/grad/kolumna/e",
          guid: "e",
          title: "Osmosmerke u Kikindi: počeo turnir",
        }),
      ]),
      { leaveOut: { paths: ["/kolumna/"], titles: ["Osmosmerka"] } },
    );
    expect(prepared.items.map((item) => item.guid)).toEqual(["4001", "e"]);
    expect(prepared).toMatchObject({ rejected: 0, skipped: 4, reasons: { not_news: 4 } });
  });

  it.each([
    ["021", "/info/srbija/1/voz", "Voz za Suboticu ide češće", true],
    ["021", "/info/srbija/2/kviz", "DNEVNI KVIZ: Reke Srbije", false],
    ["021", "/info/misljenja-i-intervjui/3/most", "Šta nam govori novi most", false],
    ["021", "/zivot/recepti/4/kiflice", "Kiflice sa džemom od šljiva", false],
    ["danas", "/vesti/drustvo/voz/", "Voz za Suboticu ide češće", true],
    ["danas", "/kolumna/petar-proba/most/", "Šta nam govori novi most", false],
    ["danas", "/zivot/kviz/reke/", "Kviz o rekama Srbije", false],
  ])("%s %s (%s) is news: %s", (slug, path, title, isNews) => {
    const source = SOURCE_REGISTRY.find((entry) => entry.slug === slug);
    if (!source) throw new Error(`no source ${slug}`);
    const link = new URL(path, source.websiteUrl).href;
    const { items } = prepareItems(parseFeed(rssFeed([entry({ link, title })])), {
      websiteUrl: source.websiteUrl,
      policy: source.fetchPolicy,
      now: NOW,
    });
    expect(items).toHaveLength(isNews ? 1 : 0);
  });

  it("treats the same words as the same content", () => {
    expect(hashContent("„Zlatna bubamara“ u Čačku", "Uvod.")).toBe(
      hashContent('"ZLATNA BUBAMARA"  u  čačku', "uvod"),
    );
    expect(hashContent("Naslov", "a b")).not.toBe(hashContent("Naslov a", "b"));
    expect(hashContent("Cena 100", "")).not.toBe(hashContent("Cena 200", ""));
  });
});

describe("explanations", () => {
  it("explains every code in Serbian without technical detail", () => {
    for (const code of ["timeout", "tls", "http_404", "http_403", "http_429", "http_502"]) {
      expect(explainFeedError(code)).toMatch(/^[A-ZČĆŠĐŽ].+\.$/);
    }
    expect(explainFeedError("http_418")).toContain("418");
    expect(explainFeedError("nesto_novo")).toContain("nije posebno opisan");
  });

  it("lists reasons with counts", () => {
    expect(describeReasons({ no_date: 3, too_old: 12, repeated: 0 })).toBe(
      "bez ispravnog datuma: 3, prestaro: 12",
    );
    expect(describeReasons({})).toBe("");
  });
});

describe("what the news panel may claim", () => {
  const facts: NewsFacts = {
    readFeeds: true,
    enabledSources: 2,
    failingSources: 0,
    lastSuccessAt: new Date(NOW.getTime() - 10 * 60_000),
    freshStories: 5,
    pollMinutes: 30,
    now: NOW,
  };

  it.each<[NewsState, Partial<NewsFacts>]>([
    ["fresh", {}],
    ["fresh", { failingSources: 1 }],
    ["quiet", { freshStories: 0 }],
    ["stale", { lastSuccessAt: new Date(NOW.getTime() - 121 * 60_000) }],
    ["stale", { lastSuccessAt: new Date(NOW.getTime() - 121 * 60_000), freshStories: 0 }],
    ["waiting", { lastSuccessAt: null, freshStories: 0 }],
    ["failing", { lastSuccessAt: null, freshStories: 0, failingSources: 1 }],
    ["off", { readFeeds: false }],
    ["demo", { enabledSources: 0 }],
    ["demo", { enabledSources: 0, readFeeds: false }],
  ])("%s", (state, change) => {
    expect(newsState({ ...facts, ...change })).toBe(state);
  });

  it("says something in every state except the good one", () => {
    for (const state of ["demo", "off", "waiting", "failing", "stale", "quiet"] as const) {
      expect(newsNotice(state, 24)).toMatch(/\.$/);
    }
    expect(newsNotice("fresh", 24)).toBeNull();
    expect(newsNotice("quiet", 24)).toContain("24 h");
  });
});
