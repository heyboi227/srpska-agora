import { findTopicalMarkers } from "@/lib/serbian/topics";
import { dropEnding } from "./matching";
import { fold, isAcronym, type Word } from "./text-checks";

/**
 * Tells people from the other names in a post, by code alone: a claim about
 * somebody by name needs a source, a remark about Vienna or Christmas does not.
 * The lists hold what a Serbian forum mentions often, and they are not complete:
 * what is missing costs one corrected draft, never a wrong post.
 */

/** Keys that case forms of one name share: "Milosavac" and "Milosavca", "Ana" and "Anom". */
function keysOf(name: string): string[] {
  const folded = fold(name);
  const short = /^(\p{L}{2})(?:[aeiou]|om)$/u.exec(folded);
  if (short) return [`${short[1]}-`];
  return [
    dropEnding(folded),
    dropEnding(folded.replace(/([^aeiou])a([^aeiou])$/, "$1$2")),
    // "Požega" only looks as if it ended like "našega".
    folded.replace(/[aeiou]$/, ""),
  ];
}

const keySet = (names: string): ReadonlySet<string> =>
  new Set(names.trim().split(/\s+/).flatMap(keysOf));

const isIn = (set: ReadonlySet<string>, { raw }: Pick<Word, "raw">) =>
  keysOf(raw).some((key) => set.has(key));

/** Without the ones that are more often another word: Vlada, Slava, Sava, Nada, Zora. */
const FIRST_NAMES = keySet(`
  Aleksandar Aleksa Andrej Andrija Bogdan Bogoljub Bojan Boris Borislav Boško Branimir
  Branislav Branko Bratislav Čedomir Dalibor Damir Damjan Danijel Danilo Darko David Dejan
  Dimitrije Dobrica Dragan Dragoljub Dragomir Dragoslav Dragiša Draško Dušan Duško Đorđe Đuro
  Emir Filip Gavrilo Goran Gojko Igor Ilija Ivan Ivica Ivo Jakov Jasmin Janko Jovan Jovica
  Kosta Konstantin Kristijan Laslo Lazar Luka Ljubiša Ljubomir Marko Marjan Marijan Mateja
  Matija Mihajlo Mihailo Milan Mile Milenko Milija Milivoje Miloš Milorad Milovan Milomir
  Milun Milutin Miodrag Mirko Miroljub Miroslav Miša Mladen Momčilo Momir Nebojša Nedeljko
  Nemanja Nenad Nikola Novak Novica Ognjen Oliver Ostoja Pavle Pera Petar Peđa Predrag Radenko
  Radiša Radislav Radivoje Radoje Radomir Radoslav Radovan Radoš Rade Rajko Ranko Ratko Relja
  Robert Saša Siniša Slaviša Slavko Slaven Slađan Slobodan Srđan Sreten Srećko Stanko
  Stanislav Stefan Stevan Stevica Stojan Strahinja Svetislav Svetozar Tadija Tihomir Todor Toma
  Tomislav Uroš Vanja Vasa Vasilije Veljko Veselin Viktor Vidoje Vladan Vladeta Vladica
  Vladimir Vladislav Vojin Vojislav Vojkan Vuk Vukašin Žarko Željko Živko Živorad Živojin Zoran
  Zvonko Zvonimir Zdravko Zlatko Zlatan Muhamed Esad Enes Rasim Sead Senad Sulejman Hasan
  Ibrahim Jusuf Mustafa Adnan Amir Ahmed
  Ana Aleksandra Anja Anđela Anđelka Andrea Anastasija Biljana Bojana Branka Branislava
  Brankica Dajana Dana Danica Danijela Darija Darinka Dejana Desanka Divna Dobrila Dragana
  Dragica Dubravka Dunja Dušanka Dušica Đurđa Ema Elena Emina Emilija Eva Gabrijela Gordana
  Gorica Hristina Irena Irina Isidora Iva Ivana Ivanka Ivona Jadranka Jana Jasmina Jasna Jelena
  Jelisaveta Jelica Jovana Jovanka Julija Katarina Ksenija Kristina Lana Lela Lena Lidija
  Ljiljana Ljubica Ljubinka Maja Marija Marijana Marina Marta Mila Milana Milena Milica
  Milijana Milka Miljana Mina Mira Mirjana Miroslava Mirela Nadežda Natalija Nataša Nevena
  Nevenka Nina Novka Olga Olivera Petra Radmila Radojka Rada Ranka Ruža Ružica Sandra Sanja
  Sara Selma Senka Slavica Slađana Smiljana Snežana Sofija Sonja Stana Stanislava Suzana
  Svetlana Tamara Tanja Tatjana Teodora Tijana Valentina Vera Verica Vesna Violeta Višnja
  Žaklina Željka Živka Zorana Zorica Zorka Zlata
`);

/** First words of many places, which are ordinary surnames too: "Mali Zvornik", "Siniša Mali". */
const PLACE_ADJECTIVES = keySet("Bela Crna Crvena Donja Gornja Mala Nova Stara Velika Sveta");

/** Places, peoples, holidays, institutions and brands that need no source. */
const COMMON_NAMES = keySet(`
  Agora Vi Vas Vam Vama Vaš Vašeg Vašem Vašim Bog Bože Gospod Zemlja Sunce Internet
  Evropa Evropska Balkan Jadran Mediteran Azija Afrika Amerika Hrvatska Bosna Hercegovina Gora
  Slovenija Makedonija Albanija Bugarska Rumunija Mađarska Austrija Nemačka Njemačka
  Švajcarska Italija Francuska Španija Portugal Grčka Turska Rusija Ukrajina Kina Japan Indija
  Engleska Britanija Švedska Norveška Danska Holandija Belgija Poljska Češka Slovačka Kanada
  Australija Dalmacija Istra Slavonija Bačka Srem Sremski Mačva Pomoravlje Podrinje Raška
  Republika
  Bosanac Bosanci Crnogorac Crnogorci Hrvat Nemac Nemci Austrijanac Austrijanci Švajcarac
  Švajcarci Italijan Mađar Rumun Bugar Rus Turčin Turci Grk Amerikanac Amerikanci Evropljanin
  Evropljani Novosađanin Novosađani
  Beč Zagreb Sarajevo Podgorica Skoplje Ljubljana Banja Banjaluka Budimpešta Temišvar Segedin
  Solun Atina Berlin Pariz London Rim Moskva Cirih Minhen Frankfurt Štutgart Njujork Čikago
  Prag Trst Graz Trebinje Mostar Split Dubrovnik Budva Kotor Nikšić Bar Bijeljina Prijedor
  Doboj Zvornik Priština Prizren Mitrovica Teslić
  Vračar Dorćol Voždovac Banjica Karaburma Čukarica Rakovica Žarkovo Zvezdara Palilula Senjak
  Dedinje Košutnjak Topčider Ada Avala Autokomanda Slavija Terazije Terazijama Gazela Brankov
  Mostarska Kalenić Prokop Zemun Liman Telep Detelinara Štrand Spens Futog
  Sava Ibar Timok Nišava Lim Uvac Drina Tisa Tamiš Begej Mlava
  Bor Arilje Ivanjica Guča Požega Bajina Bašta Čajetina Ljubovija Obrenovac Lazarevac
  Mladenovac Sopot Grocka Inđija Ruma Šid Bečej Senta Kanjiža Vrbas Kula Apatin Palanka
  Temerin Karlovci Karlovaca Pazova Pazar Kovin Crkva Knjaževac Negotin Kladovo Majdanpek
  Prokuplje Kuršumlija Aleksinac Vlasotince Surdulica Bujanovac Preševo Paraćin Ćuprija
  Despotovac Plana Topola Aranđelovac Milanovac Trstenik Aleksandrovac Brus Tutin Sjenica
  Priboj Varoš Tara Perućac Rtanj Divčibare Golija Zlatar Ovčar Kablar Rudnik Vlasina Palić
  Kosjerić Bogatić Sad Horgoš Batrovci
  Božić Uskrs Vaskrs Gospojina Sretenje Badnji Badnje Nikoljdan Jovanjdan Dan Prvi Osmi
  Unija Ujedinjene Skupština Vlada Ustav Akademija Univerzitet Ministarstvo Zavod Ulica
  Bulevar Trg Exit Lasta Tesla Pupin
  Evroliga Liga Superliga Kup Olimpijada Olimpijske Zvezda Radnički Borac Mladost Marakana
  Arena Pionir
  Google Gugl YouTube Jutjub Facebook Fejsbuk Instagram Viber WhatsApp Vikipedija Wikipedia
  Excel Word Windows Linux Android Apple Microsoft GitHub Python Java JavaScript ChatGPT
  Netflix Spotify Bluetooth Wi Fi
  EU UN UNESCO NATO SANU NBS RZS RHMZ MUP RTS GSP SPC PDV BDP AI IT TV SMS PDF GPS USB QR OK BG
  NS NBA UEFA FIFA FIBA ABA KK FK VK RK
`);

const ROMAN = /^[IVXLC]+$/;
const CAPITAL = /^\p{Lu}\p{Ll}/u;
/** "Gradić" with its endings, and what belongs to such a person: "Gradićev", "Gradićeva". */
const SURNAME = /\p{L}{2}ić(?:a|u|em|i|e|ev\p{L}{0,3})?$/u;

/** A place, an institution and the like: one of the list, or a name that ties a text to Serbia. */
const isCommon = (word: Pick<Word, "raw">): boolean =>
  isIn(COMMON_NAMES, word) || ROMAN.test(word.raw) || findTopicalMarkers(word.raw).hit;

/** A name that says nothing about anybody in particular: "Beč", "Božić", "komšija Mile". */
export const isEverydayName = (raw: string): boolean =>
  isCommon({ raw }) || isIn(PLACE_ADJECTIVES, { raw }) || isIn(FIRST_NAMES, { raw });

/** Neighbouring words that begin with a capital: "Vesna Gradić", "Novi Sad". */
function capitalisedRuns(words: readonly Word[]): Word[][] {
  const runs: Word[][] = [];
  let open: Word[] | null = null;
  for (const word of words) {
    const joins = CAPITAL.test(word.raw) && !isAcronym(word.raw);
    if (!joins) {
      open = null;
    } else if (open && word.continues) {
      open.push(word);
    } else {
      open = [word];
      runs.push(open);
    }
  }
  return runs;
}

/** Names whose owners are known already, as keys from `nameKeys`. */
export interface KnownNames {
  /** People in the news, for whom a first name or a surname alone is enough. */
  people: ReadonlySet<string>;
  /** Publishers and the forum's own personas, who are nobody in the news. */
  others: ReadonlySet<string>;
}

export const nameKeys = (words: readonly Word[]): Set<string> =>
  new Set(words.filter(({ raw }) => /^\p{Lu}/u.test(raw)).flatMap(({ raw }) => keysOf(raw)));

/**
 * The people a text names, each as the words of the name. A first name alone
 * tells nothing, unless somebody in the news bears it. Two unknown names in a
 * row inside a sentence count as a person too: "Donald Tramp".
 */
export function findPeople(words: readonly Word[], { people, others }: KnownNames): Word[][] {
  const names = capitalisedRuns(words).filter((run) => {
    if (run.every((word) => isIn(others, word))) return false;
    if (run.some((word) => isIn(people, word))) return true;
    const inside = run.filter(({ startsSentence }) => !startsSentence);
    if (inside.some((word) => SURNAME.test(word.raw) && !isIn(COMMON_NAMES, word))) return true;
    if (run.some(isCommon)) return false;
    if (run.slice(0, -1).some((word) => isIn(FIRST_NAMES, word))) return true;
    return inside.length > 1 && !run.some((word) => isIn(PLACE_ADJECTIVES, word));
  });
  // In "Ministarka Vesna Gradić" the first capital is only the sentence's.
  return names.map((run) =>
    run.filter((word) => !word.startsSentence || isIn(FIRST_NAMES, word) || isIn(people, word)),
  );
}
