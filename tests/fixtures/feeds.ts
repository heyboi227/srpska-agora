/**
 * Invented feeds in the shapes real publishers use. No publisher's text may
 * appear here: the repository is public.
 */

export interface FeedEntry {
  title: string;
  link: string;
  guid?: string;
  pubDate?: string;
  description?: string;
  extra?: string;
}

const PREFIXES =
  'xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/" ' +
  'xmlns:atom="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/"';

export function rssItem(entry: FeedEntry): string {
  const optional = (tag: string, value: string | undefined) =>
    value === undefined ? "" : `<${tag}>${value}</${tag}>`;
  return [
    "<item>",
    `<title>${entry.title}</title>`,
    `<link>${entry.link}</link>`,
    entry.guid === undefined ? "" : `<guid isPermaLink="false">${entry.guid}</guid>`,
    optional("pubDate", entry.pubDate),
    optional("description", entry.description),
    entry.extra ?? "",
    "</item>",
  ].join("\n");
}

export function rssFeed(entries: FeedEntry[], head = ""): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" ${PREFIXES}>
<channel>
<title>Izmišljeni dnevnik</title>
<link>https://www.vesti.example/</link>
<description>Test</description>
<image><url>https://www.vesti.example/logo.png</url><title>Logo</title><link>https://www.vesti.example/</link></image>
${head}
${entries.map(rssItem).join("\n")}
</channel>
</rss>`;
}

/** "Mon, 28 Dec 2026 08:00:00 +0000" */
export function rfc822(date: Date): string {
  return date.toUTCString().replace("GMT", "+0000");
}

/** A city portal: credited origin, photo tags, and the full text the forum must never read. */
export const CITY_FEED = rssFeed([
  {
    title: "<![CDATA[Novi most kod Varadina otvoren za bicikle]]>",
    link: "https://www.vesti.example/grad/1001/novi-most-kod-varadina",
    guid: "https://www.vesti.example/1001",
    pubDate: "Mon, 28 Dec 2026 08:15:00 +0100",
    description:
      "<![CDATA[<p>Biciklisti od jutros mogu da pređu <b>novi most</b>.</p><p>Pešaci čekaju do proleća.</p>]]>",
    extra:
      "<category>Grad</category><category>Saobraćaj</category><dc:creator>Izmišljena agencija</dc:creator>" +
      "<content:encoded><![CDATA[<p>TAJNI PUN TEKST</p>]]></content:encoded>" +
      '<media:content url="https://www.vesti.example/foto.jpg"><media:title>Naslov slike</media:title></media:content>',
  },
  {
    title: "Pijaca u Futogu radi i nedeljom",
    link: "https://www.vesti.example/grad/1000/pijaca-u-futogu",
    guid: "https://www.vesti.example/1000",
    pubDate: "Mon, 28 Dec 2026 06:00:00 +0100",
    description: "Prodavci su tražili duže radno vreme.",
  },
]);

/** WordPress: UTC times, an image before the text, HTML entities, and the closing credit. */
export const WORDPRESS_FEED = rssFeed([
  {
    title: "Đaci iz Čačka osvojili &#8222;Zlatnu bubamaru&#8220; &amp;ndash; prvi put",
    link: "https://www.vesti.example/drustvo/djaci-iz-cacka/?utm_source=rss&amp;utm_medium=rss",
    guid: "https://www.vesti.example/?p=2002",
    pubDate: "Mon, 28 Dec 2026 07:30:10 +0000",
    description:
      '<![CDATA[<img src="https://www.vesti.example/a.jpg" alt="slika"/><p>Učenici su nagradu dobili u Beogradu&#8230; [&#8230;]</p>\n' +
      '<p>The post <a href="https://www.vesti.example/x">Đaci iz Čačka</a> appeared first on <a href="https://www.vesti.example">Izmišljeni dnevnik</a>.</p>]]>',
    extra: "<dc:creator><![CDATA[Redakcija]]></dc:creator>",
  },
]);

/** An institution: Cyrillic, times without a day, the day only in the link, plain http. */
export const STATISTICS_FEED = rssFeed([
  {
    title: "\n   Индекси потрошачких цена, новембар 2026.\n  ",
    link: "\n http://www.vesti.example/vesti/20261228-potrosacke-cene/ \n",
    guid: "http://www.vesti.example/13417",
    pubDate: " 11:55:27 EST",
    description: "&lt;p&gt;Цене су у новембру биле у просеку више за 0,3&amp;nbsp;%.&lt;/p&gt;",
  },
  {
    title: "Запосленост, трећи квартал 2026.",
    link: "http://www.vesti.example/vesti/20261227-zaposlenost/",
    guid: "http://www.vesti.example/13416",
    pubDate: " 11:58:02 EST",
    description: "",
  },
]);

export const ATOM_FEED = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Izmišljeni dnevnik</title>
  <link href="https://www.vesti.example/"/>
  <updated>2026-12-28T08:00:00Z</updated>
  <entry>
    <title type="html">Voz za Suboticu ide &lt;i&gt;češće&lt;/i&gt;</title>
    <link rel="self" href="https://www.vesti.example/api/3003"/>
    <link rel="alternate" href="https://www.vesti.example/voz-za-suboticu"/>
    <id>urn:uuid:3003</id>
    <published>2026-12-28T06:00:00+01:00</published>
    <updated>2026-12-28T07:45:00+01:00</updated>
    <author><name>Petra Probna</name><email>petra@vesti.example</email></author>
    <category term="saobracaj" label="Saobraćaj"/>
    <summary>Novi red vožnje važi od januara.</summary>
    <content type="html">TAJNI PUN TEKST</content>
  </entry>
</feed>`;
