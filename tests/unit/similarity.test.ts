import { describe, expect, it } from "vitest";
import { THREAD_FIXTURES } from "@/fixtures/threads";
import { isSameTopic, titleMentions, topicStems } from "@/lib/serbian/similarity";

const existing = THREAD_FIXTURES.map((t) => ({ key: t.key, title: t.title, body: t.body }));

/** Keys of the seeded threads a new title would collide with (empty body: the title must suffice). */
const collisions = (title: string, body = "") =>
  existing.filter((t) => isSameTopic({ title, body }, t)).map((t) => t.key);

describe("isSameTopic", () => {
  it("catches the pair from the live run", () => {
    expect(
      collisions("Bazeni u Srbiji: kako vratiti publiku na vaterpolo i plivanje?"),
    ).toEqual(["vaterpolo"]);
  });

  it.each([
    ["Kako napuniti bazene na utakmicama vaterpolo klubova?", "vaterpolo"],
    ["Ajvar za zimu: u kojim teglama ga čuvate?", "ajvar"],
    ["Gradski prevoz u Beogradu: šta biste prvo popravili?", "prevoz"],
    ["Kupujete li povrće na pijaci ili u prodavnici?", "pijaca"],
    ["Kafana ili kafić: gde se danas u Srbiji zaista razgovara?", "kafana"],
    ["Tara za početnike: koju planinarsku stazu preporučujete?", "tara-kopaonik"],
    ["Zašto vaterpolo u Srbiji nema publiku van velikih turnira?", "vaterpolo"],
    ["Tajna srpske košarke: zašto stalno stižu novi vrhunski igrači?", "kosarka"],
    ["Može li se u Srbiji o politici raspravljati bez svađe?", "politika-rasprava"],
    ["Đerdap van razglednice: šta obići u klisuri?", "djerdap"],
    ["Prvi put na planinu: Tara ili Kopaonik?", "tara-kopaonik"],
    // Cyrillic against Cyrillic, and Latin without diacritics against Cyrillic.
    ["Ћирилица или латиница: којим писмом пишете поруке?", "pisma"],
    ["Cirilica ili latinica: kojim pismom pisete poruke?", "pisma"],
  ])("reports %s", (title, key) => {
    expect(collisions(title)).toContain(key);
  });

  it.each([
    "Odbojka u Srbiji: ko trenira decu u malim gradovima?",
    "Fudbal u Srbiji: zašto deca odlaze iz lokalnih klubova?",
    "Biciklističke staze u Beogradu: šta nedostaje?",
    "Slava u Srbiji: kako izgleda priprema trpeze danas?",
    "Biblioteke u Srbiji: koliko često pozajmljujete knjige?",
    "Muzika u Nišu: gde se svira posle ponoći?",
    "Startapi u Srbiji: da li je lakše početi u Novom Sadu?",
    "Dunavski kej u Novom Sadu: šetnja, bicikl ili kafa?",
    "Pravopis u školama Srbije: koje greške se najčešće ponavljaju?",
    "Domaći prevodi stranih romana: kako birate izdanje u Srbiji?",
    "Lokalna samouprava u Srbiji: kako građani predlažu izmene budžeta?",
    "Burek u Nišu: sa sirom, mesom ili prazan?",
    "Košarkaški tereni u naselju: ko popravlja koševe?",
    "Krsna slava u stanu: koliko gostiju stane?",
    "Omladinski sport u Srbiji: koliko koštaju članarine?",
    "Stare razglednice Beograda: šta otkrivaju o gradu?",
    "Pijace u Vojvodini: kada je najbolje ići po sir?",
    "Vidikovci na Tari u magli: vredi li ići?",
    "Рибља чорба на Дунаву: котлић или шерпа?",
    "Stari zanati u Šumadiji: ko još uči od majstora?",
  ])("lets a different topic through: %s", (title) => {
    expect(collisions(title)).toEqual([]);
  });

  it("over-reports two angles on one narrow subject", () => {
    // Known limit: Tara, trails and a weekend are shared, although the question differs.
    expect(collisions("Zaštita prirode na Tari: ko čisti staze posle vikenda?")).toEqual([
      "tara-kopaonik",
    ]);
  });

  it("keeps the seeded threads apart, except two about the same scripts question", () => {
    const pairs: string[] = [];
    existing.forEach((a, i) => {
      for (const b of existing.slice(i + 1))
        if (isSameTopic(a, b)) pairs.push(`${a.key}/${b.key}`);
    });
    expect(pairs).toEqual(["pisma/dijaspora-jezik"]);
  });

  it("looks both ways: an old title found in the new title and opening post", () => {
    const old = { title: "Slavski kolač: ko ga mesi?", body: "" };
    const fresh = {
      title: "Kolač koji okuplja celu porodicu i komšiluk u Šumadiji",
      body: "Pred slavu ga mesi najstarija žena u kući. Slavski običaji se razlikuju.",
    };
    expect(isSameTopic(fresh, old)).toBe(true);
    expect(isSameTopic({ ...fresh, body: "" }, old)).toBe(false);
  });

  it("never matches titles without topic words", () => {
    expect(
      isSameTopic({ title: "Šta je to?", body: "" }, { title: "Šta je to?", body: "" }),
    ).toBe(false);
  });
});

describe("topicStems", () => {
  it("folds inflection and script and drops function and generic words", () => {
    expect(topicStems("Slava, slavi, slavom")).toEqual(new Set(["slav"]));
    expect(topicStems("Базени и bazena u Srbiji")).toEqual(new Set(["bazen"]));
  });
});

describe("titleMentions", () => {
  it("needs every topic word of the phrase", () => {
    const title = "Linija 26: šta bi popravilo gradski prevoz u Beogradu?";
    expect(titleMentions(title, "gradski prevoz")).toBe(true);
    expect(titleMentions(title, "gradski život")).toBe(false);
    expect(titleMentions(title, "Niš")).toBe(false);
  });
});
