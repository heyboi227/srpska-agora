/**
 * Turns what a feed carries (HTML, escaped HTML, or plain text with entities)
 * into one clean line of plain text. The scanner moves forward only, so its
 * cost grows with the length of the input and never faster, whatever the input.
 */

/** HTML names for U+00A0 to U+00FF, in order. */
const LATIN_1_NAMES = (
  "nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr " +
  "deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest " +
  "Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml " +
  "ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig " +
  "agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml " +
  "eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml"
).split(" ");

const NAMED_ENTITIES = new Map<string, string>([
  ...LATIN_1_NAMES.map((name, index): [string, string] => [
    name,
    String.fromCodePoint(0xa0 + index),
  ]),
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["ndash", "–"],
  ["mdash", "—"],
  ["lsquo", "‘"],
  ["rsquo", "’"],
  ["sbquo", "‚"],
  ["ldquo", "“"],
  ["rdquo", "”"],
  ["bdquo", "„"],
  ["lsaquo", "‹"],
  ["rsaquo", "›"],
  ["hellip", "…"],
  ["bull", "•"],
  ["euro", "€"],
  ["trade", "™"],
  ["minus", "−"],
  ["ensp", " "],
  ["emsp", " "],
  ["thinsp", " "],
  ["Scaron", "Š"],
  ["scaron", "š"],
  ["Ccaron", "Č"],
  ["ccaron", "č"],
  ["Cacute", "Ć"],
  ["cacute", "ć"],
  ["Zcaron", "Ž"],
  ["zcaron", "ž"],
  ["Dstrok", "Đ"],
  ["dstrok", "đ"],
]);

const windows1252 = new TextDecoder("windows-1252");

/**
 * The numbers 128 to 159 stand for no character in Unicode. Browsers read them
 * as windows-1252, because that is what authors mean by them.
 */
export const toWindowsCharacters = (text: string): string =>
  text.replace(/[\u0080-\u009F]/g, (char) =>
    windows1252.decode(Uint8Array.of(char.charCodeAt(0))),
  );

function decodeCodePoint(value: number): string {
  const valid = value > 0 && value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff);
  return valid ? String.fromCodePoint(value) : "\uFFFD";
}

export function decodeEntities(text: string): string {
  return text.replace(
    /&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z][A-Za-z0-9]{1,9}));/g,
    (whole: string, decimal?: string, hex?: string, name?: string) => {
      if (decimal) return decodeCodePoint(Number.parseInt(decimal, 10));
      if (hex) return decodeCodePoint(Number.parseInt(hex, 16));
      return NAMED_ENTITIES.get(name ?? "") ?? whole;
    },
  );
}

/** Tags that only style the words around them; every other tag separates words. */
const INLINE_TAGS = new Set(
  "a abbr b bdi bdo cite code del dfn em font i ins kbd mark q s small span strong sub sup u wbr".split(
    " ",
  ),
);
/** Elements whose content is not text for a reader. */
const SKIPPED_ELEMENTS = new Set(["script", "style", "noscript", "iframe", "template"]);

/** Removes markup. A "<" that opens no tag is kept as text. */
export function stripTags(html: string): string {
  const lower = html.toLowerCase();
  let out = "";
  let position = 0;
  while (position < html.length) {
    const open = html.indexOf("<", position);
    if (open === -1) return out + html.slice(position);
    out += html.slice(position, open);
    if (html.startsWith("<!--", open)) {
      const end = html.indexOf("-->", open + 4);
      if (end === -1) return out;
      position = end + 3;
      continue;
    }
    const tag = /^<[/!?]?([a-z][a-z0-9:-]{0,30})/.exec(lower.slice(open, open + 34));
    if (!tag) {
      out += "<";
      position = open + 1;
      continue;
    }
    const close = html.indexOf(">", open);
    if (close === -1) return out;
    const name = tag[1] ?? "";
    if (!INLINE_TAGS.has(name)) out += " ";
    position = close + 1;
    if (SKIPPED_ELEMENTS.has(name) && lower[open + 1] !== "/") {
      const end = lower.indexOf(`</${name}`, position);
      if (end === -1) return out;
      position = end;
    }
  }
  return out;
}

/** Control, zero-width and text-direction characters, which hide or reorder what a reader sees. */
const INVISIBLE =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\uFFF9-\uFFFB]/g;

/** Everything that a fragment of HTML says, sign for sign. */
export const extractText = (html: string): string =>
  toWindowsCharacters(decodeEntities(stripTags(html)));

/** One line of plain text, in composed Unicode, with single spaces. */
export function toPlainText(html: string): string {
  return extractText(html).replace(INVISIBLE, "").normalize("NFC").replace(/\s+/g, " ").trim();
}

/** WordPress adds this sentence to every excerpt; it is not part of the text. */
const WORDPRESS_CREDIT = /\s*The post .{1,400} appeared first on .{1,120}$/;
/** "…" and "[…]" at the end, which say only that the text goes on. */
const CONTINUES = /(?:\s?(?:\[(?:…|\.{3})\]|…|\.{3}))+$/;

/** The start of a publisher's text, cut at a word, for internal use. */
export function toExcerpt(html: string, maxChars: number): string {
  const text = toPlainText(html).replace(WORDPRESS_CREDIT, "").trim();
  if (text.length <= maxChars) return text.replace(CONTINUES, "");
  const cut = text.slice(0, maxChars);
  const lastSpace = cut.lastIndexOf(" ");
  return (lastSpace > maxChars / 2 ? cut.slice(0, lastSpace) : cut).trimEnd();
}
