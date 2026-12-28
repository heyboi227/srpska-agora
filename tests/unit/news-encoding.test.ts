import { describe, expect, it } from "vitest";
import { CONTROL_NEWS, TUNING_NEWS } from "@/fixtures/labelled-news";
import { looksMisencoded } from "@/lib/news/encoding";
import { toWindowsCharacters } from "@/lib/news/text";
import { encodeOld } from "@/lib/simulation/news/rss";

/** Invented news in both scripts, each with its headline and excerpt. */
const NEWS = [...TUNING_NEWS, ...CONTROL_NEWS].map(
  ({ title, excerpt }) => `${title}\n${excerpt}`,
);

/** The texts that somebody stored in one character set and another one read in the second. */
function misread(written: string, read: string): string[] {
  return NEWS.flatMap((text) => {
    const bytes = written === "utf-8" ? Buffer.from(text) : encodeOld(text, written);
    // Only Cyrillic letters have a place in windows-1251, and only Latin ones in the others.
    if (written !== "utf-8" && new TextDecoder(written).decode(bytes) !== text) return [];
    const garbled = toWindowsCharacters(new TextDecoder(read).decode(bytes));
    return garbled === text ? [] : [garbled];
  });
}

describe("text read in the wrong character set", () => {
  it.each([
    ["utf-8", "windows-1250", 0],
    ["utf-8", "windows-1251", 0],
    ["utf-8", "windows-1252", 0],
    ["utf-8", "iso-8859-2", 0],
    ["windows-1251", "windows-1250", 0],
    ["windows-1251", "windows-1252", 0],
    ["windows-1251", "iso-8859-2", 0],
    ["windows-1250", "windows-1251", 0],
    // "Porodiène" alone could be French.
    ["windows-1250", "windows-1252", 1],
    ["iso-8859-2", "windows-1252", 1],
  ])("is recognised: %s as %s, except for %i of them", (written, read, missed) => {
    const garbled = misread(written, read);
    expect(garbled.length).toBeGreaterThan(20);
    expect(garbled.filter((text) => !looksMisencoded(text))).toHaveLength(missed);
  });

  it.each([
    "Uhap\u00c5\u00a1en osumnji\u00c4\u008deni",
    "Sud: \u00e2\u20ac\u017eNije bilo dokaza\u00e2\u20ac\u0153",
    "Gra?ani ?ekaju most",
    "Radovi kod Kanji??e",
    "Mo\u00bee i bez dozvole",
    "Voza\u00e8 kamiona pobegao",
  ])("also when only a word or a mark shows it: %s", (text) => {
    expect(looksMisencoded(text)).toBe(true);
  });

  it("is no Serbian text as it should be", () => {
    expect(NEWS.filter(looksMisencoded)).toEqual([]);
  });

  it.each([
    "Citroën i Björk Röyksopp u Beogradu",
    "Première u Genève, Molière u Nišu",
    "Scène iz filma, caffè i hygiène",
    "São Paulo, Łódź i Zürich: gde je najskuplje",
    "Magyar Szó: Az önkormányzat új döntése",
    "Slovo „Đ“ slavi rođendan",
    "Рјешење за Сљеме и Сјеницу, Њемачка чека",
    "Citroën у Нишу, NATO-а нема",
    "Cena¹ je ista, temperatura 20 °C",
    "Ko je ko?Odgovor je jasan",
    "Prijave na https://prijava.example/obrazac?id=7 do petka",
    "",
  ])("is not every unusual letter: %s", (text) => {
    expect(looksMisencoded(text)).toBe(false);
  });
});
