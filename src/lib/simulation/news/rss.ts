/** Writes RSS feeds for the tests and the simulation. The texts have to be valid XML already. */

export interface FeedEntry {
  title: string;
  link: string;
  guid?: string;
  pubDate?: string;
  description?: string;
  /** Further elements of the item, as XML. */
  extra?: string;
}

const PREFIXES =
  'xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/" ' +
  'xmlns:atom="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/"';

function rssItem(entry: FeedEntry): string {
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

export function rssFeed(entries: readonly FeedEntry[], head = ""): string {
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

/**
 * The bytes of a text in an old character set. A letter that has no place there
 * becomes "?", which is what old systems make of it.
 */
export function encodeOld(text: string, charset: string): Buffer {
  const decoder = new TextDecoder(charset);
  const bytes = new Map(
    Array.from({ length: 256 }, (_, byte) => [decoder.decode(Uint8Array.of(byte)), byte]),
  );
  return Buffer.from([...text].map((letter) => bytes.get(letter) ?? 0x3f));
}
