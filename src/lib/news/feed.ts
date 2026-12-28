import { SaxesParser } from "saxes";
import { FeedError } from "./errors";

/**
 * Reads RSS 2.0, RSS 1.0 and Atom into plain records, as untrusted input.
 *
 * The parser never follows or expands anything a document defines: no external
 * entities, no document type entities, no includes. Full article texts
 * (`content:encoded`, Atom `content`) are not even collected. Broken XML is
 * tolerated up to a limit, because real feeds have stray characters; an item
 * counts only when its own element was closed.
 */

export interface RawFeedItem {
  title: string;
  link: string;
  guid: string;
  /** RSS says whether the guid is also the item's address. */
  guidIsLink: boolean;
  published: string;
  updated: string;
  description: string;
  creator: string;
  categories: string[];
}

export interface ParsedFeed {
  format: "rss" | "atom";
  items: RawFeedItem[];
  /** Places where the XML was broken but readable. */
  xmlErrors: number;
}

const MAX_ITEMS = 500;
const MAX_FIELD_CHARS = 20_000;
const MAX_CATEGORIES = 20;
const MAX_DEPTH = 64;
const MAX_XML_ERRORS = 200;

type TextField = Exclude<keyof RawFeedItem, "guidIsLink" | "categories">;

const RSS_FIELDS: Record<string, TextField | "category"> = {
  title: "title",
  link: "link",
  guid: "guid",
  pubdate: "published",
  "dc:date": "published",
  "atom:updated": "updated",
  description: "description",
  "dc:creator": "creator",
  category: "category",
};

const ATOM_FIELDS: Record<string, TextField | "category"> = {
  title: "title",
  id: "guid",
  published: "published",
  updated: "updated",
  summary: "description",
  category: "category",
};

const ROOTS: Record<string, ParsedFeed["format"]> = {
  rss: "rss",
  "rdf:rdf": "rss",
  feed: "atom",
};

const emptyItem = (): RawFeedItem => ({
  title: "",
  link: "",
  guid: "",
  guidIsLink: false,
  published: "",
  updated: "",
  description: "",
  creator: "",
  categories: [],
});

/**
 * Bytes to text. Text that is valid UTF-8 is UTF-8, whatever the headers claim;
 * otherwise the HTTP header decides, then the XML declaration.
 */
export function decodeFeed(body: Uint8Array, contentType: string | null): string {
  if (body[0] === 0xfe && body[1] === 0xff) return new TextDecoder("utf-16be").decode(body);
  if (body[0] === 0xff && body[1] === 0xfe) return new TextDecoder("utf-16le").decode(body);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    // Not UTF-8: look for a declared legacy encoding.
  }
  const head = new TextDecoder("latin1").decode(body.subarray(0, 200));
  const label =
    /charset\s*=\s*"?([\w.:-]{2,40})/i.exec(contentType ?? "")?.[1] ??
    /<\?xml[^>]*\bencoding\s*=\s*["']([\w.:-]{2,40})["']/i.exec(head)?.[1];
  if (!label) throw new FeedError("bad_encoding", "neither UTF-8 nor a declared encoding");
  try {
    return new TextDecoder(label).decode(body);
  } catch {
    throw new FeedError("bad_encoding", `unknown text encoding: ${label}`);
  }
}

const BARE_AMPERSAND = /&(?!(?:#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});)/g;

/**
 * A lone "&" in a headline or a link is the most common mistake in feeds, and
 * the parser would read on until the next ";", losing whole items. Outside
 * CDATA, where "&" is allowed, it becomes "&amp;".
 */
function repairAmpersands(xml: string): { text: string; repaired: number } {
  let text = "";
  let repaired = 0;
  let position = 0;
  while (position < xml.length) {
    const start = xml.indexOf("<![CDATA[", position);
    const plainEnd = start === -1 ? xml.length : start;
    text += xml.slice(position, plainEnd).replace(BARE_AMPERSAND, () => {
      repaired += 1;
      return "&amp;";
    });
    if (start === -1) break;
    const end = xml.indexOf("]]>", start);
    position = end === -1 ? xml.length : end + 3;
    text += xml.slice(start, position);
  }
  return { text, repaired };
}

export function parseFeed(xml: string): ParsedFeed {
  const source = repairAmpersands(xml);
  const parser = new SaxesParser({ xmlns: false, position: false } as const);
  const items: RawFeedItem[] = [];
  let format: ParsedFeed["format"] | undefined;
  let xmlErrors = source.repaired;
  let depth = 0;

  let item: RawFeedItem | undefined;
  let itemDepth = 0;
  let field: TextField | "category" | undefined;
  let fieldText = "";

  const append = (text: string) => {
    if (field && fieldText.length < MAX_FIELD_CHARS) {
      fieldText += text.slice(0, MAX_FIELD_CHARS - fieldText.length);
    }
  };

  parser.on("error", (error) => {
    xmlErrors += 1;
    if (xmlErrors > MAX_XML_ERRORS) {
      throw new FeedError("not_a_feed", `too many XML errors, the last one: ${error.message}`);
    }
  });

  parser.on("opentag", (tag) => {
    depth += 1;
    const name = tag.name.toLowerCase();
    if (!format) {
      format = ROOTS[name];
      if (!format) throw new FeedError("not_a_feed", `the document starts with <${name}>`);
      return;
    }
    if (depth > MAX_DEPTH) throw new FeedError("not_a_feed", "elements are nested too deeply");

    if (!item) {
      if (name === (format === "rss" ? "item" : "entry") && items.length < MAX_ITEMS) {
        item = emptyItem();
        itemDepth = depth;
      }
      return;
    }
    if (format === "atom") {
      if (depth === itemDepth + 1 && name === "link") {
        const rel = tag.attributes.rel ?? "alternate";
        if (rel === "alternate" && !item.link) item.link = tag.attributes.href ?? "";
        return;
      }
      if (depth === itemDepth + 1 && name === "category") {
        const term = tag.attributes.label ?? tag.attributes.term ?? "";
        if (term && item.categories.length < MAX_CATEGORIES) item.categories.push(term);
        return;
      }
      // The author's name sits one level deeper: <author><name>…</name></author>.
      if (depth === itemDepth + 2 && name === "name" && !item.creator) {
        field = "creator";
        fieldText = "";
        return;
      }
    }
    if (depth !== itemDepth + 1) return;
    field = (format === "rss" ? RSS_FIELDS : ATOM_FIELDS)[name];
    fieldText = "";
    if (field === "guid") item.guidIsLink = tag.attributes.isPermaLink !== "false";
  });

  parser.on("text", append);
  parser.on("cdata", append);

  parser.on("closetag", () => {
    if (item && depth === itemDepth) {
      items.push(item);
      item = undefined;
      field = undefined;
    } else if (item && field && depth <= itemDepth + 2) {
      const closesField = depth === itemDepth + 1 || field === "creator";
      if (closesField) {
        const text = fieldText.trim();
        if (field === "category") {
          if (text && item.categories.length < MAX_CATEGORIES) item.categories.push(text);
        } else if (!item[field]) {
          item[field] = text;
        }
        field = undefined;
      }
    }
    depth -= 1;
  });

  if (xmlErrors > MAX_XML_ERRORS) throw new FeedError("not_a_feed", "too many XML errors");
  try {
    parser.write(source.text).close();
  } catch (error) {
    if (error instanceof FeedError) throw error;
    throw new FeedError("not_a_feed", error instanceof Error ? error.message : String(error));
  }
  if (!format) throw new FeedError("not_a_feed", "the document has no elements");
  return { format, items, xmlErrors };
}
