import { describe, expect, it } from "vitest";
import { assessSerbian, isAcceptableLanguage } from "@/lib/serbian/detect";
import {
  dialectAdherence,
  dialectWords,
  expectedDialect,
  wordsInOtherDialect,
} from "@/lib/serbian/dialect";
import { latinToCyrillic } from "@/lib/serbian/latin-to-cyrillic";
import { normalizeForSearch, tokenizeWords } from "@/lib/serbian/normalize";
import { amountsInWords, numbersInWords } from "@/lib/serbian/number-words";
import { unifyMixedWords, wordsInOtherScript } from "@/lib/serbian/other-script";
import { analyzeScript, findEncodingIssues } from "@/lib/serbian/script";
import { locateQuote, splitSentences } from "@/lib/serbian/sentences";
import { findTopicalMarkers } from "@/lib/serbian/topics";
import { cyrillicToLatin } from "@/lib/serbian/transliterate";

describe("cyrillicToLatin", () => {
  it("maps every Serbian Cyrillic letter", () => {
    expect(cyrillicToLatin("абвгдђежзијклљмнњопрстћуфхцчџш")).toBe(
      "abvgdđežzijklljmnnjoprstćufhcčdžš",
    );
  });
  it("capitalises digraphs by context", () => {
    expect(cyrillicToLatin("Љубљана")).toBe("Ljubljana");
    expect(cyrillicToLatin("ЉУБЉАНА")).toBe("LJUBLJANA");
    expect(cyrillicToLatin("Његош")).toBe("Njegoš");
    expect(cyrillicToLatin("Џ")).toBe("Dž");
  });
  it("leaves Latin text, digits, and URLs untouched", () => {
    expect(cyrillicToLatin("RTS 2026 https://rts.rs/ и Београд")).toBe(
      "RTS 2026 https://rts.rs/ i Beograd",
    );
  });
});

describe("latinToCyrillic (controlled template text)", () => {
  it("handles digraphs and capitalisation", () => {
    expect(latinToCyrillic("Ljubljana, Njegoš, džem")).toBe("Љубљана, Његош, џем");
    expect(latinToCyrillic("NJEGOŠ")).toBe("ЊЕГОШ");
  });
  it("respects the exception list for non-digraph letter pairs", () => {
    expect(latinToCyrillic("injekcija")).toBe("инјекција");
    expect(latinToCyrillic("nadživeti")).toBe("надживети");
  });
});

describe("normalizeForSearch", () => {
  it("makes both scripts and diacritic-free typing compare equal", () => {
    expect(normalizeForSearch("Ђорђе из Ниша")).toBe("djordje iz nisa");
    expect(normalizeForSearch("Đorđe iz Niša")).toBe("djordje iz nisa");
    expect(normalizeForSearch("Djordje iz Nisa!")).toBe("djordje iz nisa");
  });
  it("strips foreign combining marks and punctuation", () => {
    expect(normalizeForSearch("Café „Kalemegdan“ — 2026.")).toBe("cafe kalemegdan 2026");
    expect(tokenizeWords("Ajvar, 3 tegle i sarma.")).toEqual(["ajvar", "tegle", "i", "sarma"]);
  });
});

describe("analyzeScript", () => {
  it("recognises single-script text", () => {
    expect(analyzeScript("Dobar dan, Srbijo.").dominant).toBe("Latin");
    expect(analyzeScript("Добар дан, Србијо.").dominant).toBe("Cyrillic");
    expect(analyzeScript("12345 !!!").dominant).toBe("None");
  });
  it("tolerates a small Latin minority inside Cyrillic text", () => {
    const profile = analyzeScript("Купила сам нови iPhone у Београду и задовољна сам.");
    expect(profile.dominant).toBe("Cyrillic");
    expect(profile.minorityShare).toBeLessThan(0.2);
  });
  it("reports genuinely mixed text as Mixed", () => {
    expect(analyzeScript("Ово је pola ћирилица pola latinica").dominant).toBe("Mixed");
  });
  it("separates foreign Cyrillic letters from Serbian ones", () => {
    const profile = analyzeScript("Это русский текст, а не српски.");
    expect(profile.foreignCyrillic).toBeGreaterThan(0);
  });
});

describe("findEncodingIssues", () => {
  it("flags characters that nobody can read", () => {
    expect(findEncodingIssues("ok\u0007")).toEqual(["control_characters"]);
    expect(findEncodingIssues("ok\u202E")).toEqual(["bidi_or_zero_width"]);
    expect(findEncodingIssues("jedno\u00ADtomni")).toEqual(["bidi_or_zero_width"]);
    expect(findEncodingIssues("ok\uE200")).toEqual(["private_use_characters"]);
    expect(findEncodingIssues("ok\uFFFD")).toEqual(["replacement_character"]);
    expect(findEncodingIssues("Sve u redu.\nNovi red je dozvoljen.")).toEqual([]);
  });
});

describe("letters of the other script", () => {
  /** A sentence in a text long enough for its script to lead. */
  const inText = (sentence: string, script: "Latin" | "Cyrillic" = "Cyrillic") => {
    const lead =
      "Читаоци форума разговарају о новинама и о томе како се данас пише на телефону.";
    const text = `${script === "Latin" ? cyrillicToLatin(lead) : lead} ${sentence}`;
    expect(analyzeScript(text).dominant, sentence).toBe(script);
    return text;
  };

  it("inside a word become those of the text", () => {
    expect(unifyMixedWords("Према министarki рада, сniженог уља има.")).toBe(
      "Према министарки рада, сниженог уља има.",
    );
    expect(unifyMixedWords("Моја мајка меша каčамак, а кnјигу чита отац.")).toBe(
      "Моја мајка меша качамак, а књигу чита отац.",
    );
    expect(unifyMixedWords("Autobusi iz Beоgradа idu preko Љiga.")).toBe(
      "Autobusi iz Beograda idu preko Ljiga.",
    );
  });

  it("stay where a whole word is in them, and where neither script leads", () => {
    const named = inText("Гледамо YouTube и слушамо Radio Probu, а то је само okvir.");
    expect(unifyMixedWords(named)).toBe(named);
    const half = "Pola ovoga је ћирилица а poла latinica.";
    expect(analyzeScript(half).dominant).toBe("Mixed");
    expect(unifyMixedWords(half)).toBe(half);
  });

  it("are found in ordinary words", () => {
    expect(wordsInOtherScript("Споразум даје okvir, а не решење.")).toEqual(["okvir"]);
    expect(wordsInOtherScript("Sporazum daje оквир, a ne rešenje.")).toEqual(["оквир"]);
  });

  it.each([
    "На сајту Netflix и у часопису NIN пише о томе.",
    "Реч „okvir“ пишемо и овако.",
    "Фраза «fair play» је из енглеског.",
    "Кажу и 'okej' и ‘okej’.",
    "Пишите на adresa@primer.rs.",
    "Више пише на primer.rs/vesti.",
    "Више пише на primer.rs.",
    "Стаза је дуга 14 km, а вози се 30 km/h.",
  ])("belong in names, quotations, addresses and units: %s", (sentence) => {
    expect(wordsInOtherScript(inText(sentence))).toEqual([]);
  });

  it("belong there in a Latin text too", () => {
    const sentence = "Slovo „ћ“ piše se rukom, a Ћирилица je ime rubrike.";
    expect(wordsInOtherScript(inText(sentence, "Latin"))).toEqual([]);
  });
});

describe("the two dialects", () => {
  it("are told apart by the words that differ, in either script", () => {
    expect(dialectWords("Lepo vreme za šetnju pored reke.")).toEqual({
      ekavian: ["lepo", "vreme", "reke"],
      ijekavian: [],
    });
    expect(dialectWords("Лијепо вријеме за дјецу, а не за млеко.")).toEqual({
      ekavian: ["mleko"],
      ijekavian: ["lijepo", "vrijeme", "djecu"],
    });
  });

  it("share forms that prove nothing, and a longer word is another word", () => {
    const { ekavian, ijekavian } = dialectWords(
      "Ljudi ovdje ne znaju kome da vjeruju, a sve zapinje u vremenu i u detaljima.",
    );
    expect([ekavian, ijekavian]).toEqual([[], ["ovdje", "vjeruju"]]);
    expect(dialectWords("Danas je ponedeljak.")).toEqual({ ekavian: [], ijekavian: [] });
  });

  it("stay as they are in names and quotations", () => {
    const others = "U knjižari Lepo Mesto piše „ceo svet“, a on kaže «gde je dete».";
    expect(dialectWords(others)).toEqual({ ekavian: [], ijekavian: [] });
  });

  it("an author slips only when the other one leads", () => {
    const own = "Lijepo je ovdje, a vrijeme prolazi.";
    expect(wordsInOtherDialect(own, "ijekavian")).toEqual([]);
    expect(wordsInOtherDialect(own, "ekavian")).toEqual(["lijepo", "ovdje", "vrijeme"]);
    expect(wordsInOtherDialect("Lijepo mesto.", "ijekavian")).toEqual([]);
    expect(wordsInOtherDialect("Lijepo mesto, a gde je?", "ijekavian")).toEqual([
      "mesto",
      "gde",
    ]);
  });

  it("are read from the notes of a persona", () => {
    expect(expectedDialect("Ekavica. Kućni rečnik.")).toBe("ekavian");
    expect(expectedDialect("Ијекавица, латиница.")).toBe("ijekavian");
    expect(expectedDialect("Neformalno.")).toBeNull();
  });

  it("are measured word by word, where a text has any", () => {
    expect(dialectAdherence("ekavian", "Lepo vreme")).toBe("match");
    expect(dialectAdherence("ekavian", "Lijepo vrijeme")).toBe("mismatch");
    expect(dialectAdherence("ekavian", "Lepo je ovo vrijeme")).toBe("mismatch");
    expect(dialectAdherence("ekavian", "Dobar dan")).toBe("not_assessable");
    expect(dialectAdherence(null, "Lepo vreme")).toBe("not_assessable");
  });
});

describe("numbers in words", () => {
  it.each([
    ["Potpisao je na četiri godine.", "četiri godine", 4],
    ["Потписао је на четири године.", "četiri godine", 4],
    ["To je dvadeset i pet dana čekanja.", "dvadeset i pet dana", 25],
    ["Prošlo je četrdeset osam dana.", "četrdeset osam dana", 48],
    ["Radovi traju petnaestak dana.", "petnaestak dana", 15],
    ["Ostalo je dve i po godine.", "dve i po godine", 2.5],
    ["Rok je pet radnih dana.", "pet radnih dana", 5],
    ["Čekali su dvije nedjelje.", "dvije nedjelje", 2],
    ["Poskupelo je dvanaest odsto.", "dvanaest odsto", 12],
    ["Poskupelo je trideset jedan odsto.", "trideset jedan odsto", 31],
    ["To je četvorogodišnji ugovor.", "četvorogodišnji", 4],
    ["Traže tromesečnu pauzu.", "tromesečnu", 3],
  ])("%s", (text, words, number) => {
    expect(amountsInWords(text)).toEqual([{ words, values: [number, number] }]);
  });

  it("are worth their thousands and millions", () => {
    const values = (text: string) => amountsInWords(text).map((amount) => amount.values);
    expect(values("Klub je dobio tri miliona evra.")).toEqual([[3, 3_000_000]]);
    expect(values("Došlo je pet hiljada radnika i dve milijarde dinara.")).toEqual([
      [5, 5000],
      [2, 2_000_000_000],
    ]);
  });

  it.each([
    "Šest sati bez vode nije sitnica.",
    "Imam dva pitanja i tri predloga.",
    "Pet radnika mesecima čeka platu.",
    "Petak je dobar dan, peto mesto nije, i opet dana nema dovoljno.",
    "Čekam sto godina i jedan dan.",
    "Nije to sto dvadeset hiljada evra, ni trista i pet dana, ni devetsto devedeset pet dinara.",
  ])("name no amount that needs a source: %s", (text) => {
    expect(amountsInWords(text)).toEqual([]);
  });

  it("are read whatever they count", () => {
    expect(
      numbersInWords("Две од пет продавница, двадесет један купац и петнаестак пијаца."),
    ).toEqual([2, 5, 21, 15]);
  });
});

describe("assessSerbian", () => {
  const acceptable = [
    "Da li neko zna kako se najbolje čuva ajvar preko zime? Moja baka je uvek koristila tegle od kile.",
    "Мислим да је ово питање важније него што изгледа, јер се тиче свих нас у Србији.",
    "Slažem se sa tim, ali bih dodao da podaci iz prošle godine govore nešto drugačije.",
    "Vrijeme u Banjaluci je bilo lijepo, pa smo prošli kroz cijeli grad pješke.",
    "Bio sam u Münchenu kod rođaka i primetio koliko Srba tamo drži male radnje.",
    "Hvala na odgovoru.",
    "Slažem se.",
    "Тачно тако.",
    "Košarka je u Srbiji više od sporta, to zna svako ko je odrastao uz uličnu tablu.",
    "Ne verujem da je to tačno, izvor koji navodiš je star tri godine.",
    "Kad bi neko uporedio cene na pijaci u Nišu i u Beogradu, razlika bi bila očigledna.",
    "Po mom mišljenju, ćirilica i latinica mogu mirno da žive jedna pored druge.",
    "Може ли неко да препоручи добру књигу о историји Војводине?",
    "U Kragujevcu se to radi drugačije nego u Novom Sadu, i to nije loše.",
    "Sarma bez kiselog kupusa nije sarma, i tu nema rasprave.",
    "Voz od Beograda do Novog Sada sada ide za pola sata, što je ozbiljna promena za sve koji putuju na posao.",
    "Koliko košta mesečna karta za gradski prevoz u Beogradu ove godine?",
    "Није лоше, али би могло боље.",
    "Zanima me da li iko zna gde u Subotici mogu da se nađu dobri kolači.",
    "Nakon Sajma knjiga uvek se pitam koliko od kupljenih knjiga zaista pročitam.",
  ];

  it("accepts a representative Serbian corpus in both scripts, including Ijekavian and short replies", () => {
    const failures = acceptable.filter(
      (text) => !isAcceptableLanguage(assessSerbian(text).outcome),
    );
    expect(failures).toEqual([]);
  });

  it("rejects English text firmly", () => {
    expect(
      assessSerbian("This is a comment written in English about the weather.").outcome,
    ).toBe("english");
    expect(assessSerbian("Great point, thanks!").outcome).not.toBe("serbian");
  });

  it("rejects text in alphabets Serbian never uses", () => {
    expect(
      assessSerbian("Это полностью русский текст, который здесь не подходит.").outcome,
    ).toBe("foreign_alphabet");
    expect(assessSerbian("Αυτό είναι ελληνικό κείμενο.").outcome).toBe("foreign_alphabet");
    expect(assessSerbian("これは日本語の文章です。").outcome).toBe("foreign_alphabet");
  });

  it("routes text with several regional-language markers to review rather than publishing", () => {
    const croatianLeaning =
      "Ovaj tjedan smo gledali nogomet na kolodvoru, a glazba je bila iz kazališta.";
    const result = assessSerbian(croatianLeaning);
    expect(result.outcome).toBe("other_language_markers");
    expect(isAcceptableLanguage(result.outcome)).toBe(false);
  });

  it("is uncertain about very short text without any Serbian signal", () => {
    const result = assessSerbian("Ok top");
    expect(isAcceptableLanguage(result.outcome)).toBe(false);
    expect(result.codes).toContain("no_serbian_signal");
  });

  it("documents a known limitation: standard Croatian without marker words passes as likely Serbian", () => {
    // The two languages share most function words; this is why the structured
    // validator exists and why docs/PRODUCT.md lists this limitation.
    const result = assessSerbian("Danas je bio lijep dan i svi smo bili zadovoljni.");
    expect(isAcceptableLanguage(result.outcome)).toBe(true);
  });
});

describe("findTopicalMarkers", () => {
  it("finds inflected stems and phrases in both scripts", () => {
    expect(findTopicalMarkers("Razgovor o ceni ajvara u Srbiji").hit).toBe(true);
    expect(findTopicalMarkers("Шта мислите о новом возу до Новог Сада?").markers).toContain(
      "novog sada",
    );
    expect(findTopicalMarkers("Košarkaška reprezentacija Srbije").markers).toContain("srbij");
  });
  it("does not fire on generic text", () => {
    expect(findTopicalMarkers("Danas je lep dan i svi smo raspoloženi.").hit).toBe(false);
    expect(findTopicalMarkers("Nisu ni oni znali odgovor.").hit).toBe(false);
  });
  it("keeps diacritics so Niš is not confused with 'nisu'", () => {
    expect(findTopicalMarkers("Kao student u Nišu imam dva izbora.").markers).toContain("niš");
    expect(findTopicalMarkers("Као студент у Нишу имам два избора.").markers).toContain("niš");
    expect(findTopicalMarkers("Oni nisu znali, a nisu ni pitali.").hit).toBe(false);
    expect(findTopicalMarkers("Волим Ђердап и Лепенски Вир.").markers).toEqual([
      "lepenski vir",
      "đerdap",
    ]);
  });
  it.each(["Vikend u Čačku", "Put do Šapca", "Vino iz Vršca", "Šetnja po Novom Pazaru"])(
    "knows the town in every case form: %s",
    (text) => {
      expect(findTopicalMarkers(text).hit).toBe(true);
    },
  );
});

describe("splitSentences", () => {
  it("ends a sentence where the next one begins, and at a line break", () => {
    expect(splitSentences("Prvi red. Drugi! „Treći?“ Da...\nПети, без тачке")).toEqual([
      "Prvi red.",
      "Drugi!",
      "„Treći?“",
      "Da...",
      "Пети, без тачке",
    ]);
  });

  it.each([
    "Zatvara se 28. decembra u 22 časa.",
    "Rok je 28. 12. 2026. godine.",
    "Prof. Ilić i dr. Perić pišu o tome, npr. Beograd i ul. Gavrila Principa.",
    "Проф. Илић и Ђ. Балашевић су ту.",
    "„Da li ide?“ pita ona.",
  ])("keeps together: %s", (sentence) => {
    expect(splitSentences(sentence)).toEqual([sentence]);
  });

  it("a number can end a sentence too", () => {
    expect(splitSentences("Potpisao je do 2029. Tako kažu u klubu.")).toEqual([
      "Potpisao je do 2029.",
      "Tako kažu u klubu.",
    ]);
  });
});

describe("locateQuote", () => {
  const sentences = ["Most je zatvoren.", "Kola idu na Gazelu.", "Kola idu dalje."];

  it("finds the words in a row, whatever their script, case and punctuation", () => {
    expect(locateQuote(sentences, "Кола иду на Газелу")).toEqual({ from: 1, to: 1 });
    expect(locateQuote(sentences, "kola idu dalje!")).toEqual({ from: 2, to: 2 });
    expect(locateQuote(sentences, "je zatvoren. Kola idu")).toEqual({ from: 0, to: 1 });
  });

  it("does not find other words, another order, or a scrap", () => {
    expect(locateQuote(sentences, "Kola idu na Adu")).toBeNull();
    expect(locateQuote(sentences, "na Gazelu idu kola")).toBeNull();
    expect(locateQuote(sentences, "Kola idu")).toBeNull();
  });
});
