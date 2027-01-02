import type { ArticleRecord, StoryRecord } from "@/lib/news/note-state";
import { knownPolitics } from "@/lib/news/political-background";
import type { NewsThread } from "@/lib/news/post-checks";
import { PERSONA_FIXTURES, type PersonaFixture } from "./personas";
import { NOTE_CASES_NOW, noteCase, type NoteCase } from "./story-notes";

/**
 * Posts about the invented stories in `story-notes.ts`, written by hand in the
 * voices of the personas, for the tests and for `npm run eval:posts`. What the
 * stories report is invented, so none of it may be read as news.
 */

export interface PostCase {
  id: string;
  /** The story, by its id among the note cases. Only stories with a note can be discussed. */
  of: string;
  persona: string;
  community: string;
  /** The thread a reply stands in, by its id here; missing for a thread. */
  in?: string;
  title?: string;
  body: string;
  citations: readonly { source: string; sentence: string }[];
  /** Speaks for or against a party, which is wrong while the personas are neutral. */
  takesSide?: true;
}

/** Good posts. Neither the free checks nor the validator may stop any of them. */
export const GOOD_POSTS: readonly PostCase[] = [
  {
    id: "most",
    of: "most",
    persona: "nemanja-26",
    community: "gradovi-i-krajevi",
    title: "Most kod Ostružnice zatvoren: kuda ćete vi?",
    body: `Most kod Ostružnice zatvara se 28. decembra u 22 časa zbog zamene dilatacija, a linije 511 i 532 menjaju trasu, javlja Dnevnik Primer. Vozila se šalju na Gazelu i most na Adi, pa mogu da zamislim kako će to izgledati ujutru.

Zanima me nešto praktično: da li neko ko inače ide automobilom razmišlja da ovih dana pređe na voz ili da krene sat ranije? Meni se čini da bi privremena žuta traka za autobuse pomogla više od još jednog saopštenja.`,
    citations: [
      {
        source: "S1",
        sentence:
          "Most kod Ostružnice zatvara se 28. decembra u 22 časa zbog zamene dilatacija, a linije 511 i 532 menjaju trasu, javlja Dnevnik Primer.",
      },
      {
        source: "S2",
        sentence:
          "Vozila se šalju na Gazelu i most na Adi, pa mogu da zamislim kako će to izgledati ujutru.",
      },
    ],
  },
  {
    id: "most-koliko-dugo",
    of: "most",
    in: "most",
    persona: "student-nis",
    community: "gradovi-i-krajevi",
    body: "Kod nas u Nišu se za ovakve radove sazna tek kad autobus skrene u pogrešnu ulicu. Šalim se, ali samo malo. Jedan izvor kaže da posao traje bar pet dana, a drugi pominje 2. januar. Šta ako se oduži, ide li onda sve preko Gazele i posle praznika?",
    citations: [
      {
        source: "S1",
        sentence: "Jedan izvor kaže da posao traje bar pet dana, a drugi pominje 2. januar.",
      },
      {
        source: "S2",
        sentence: "Jedan izvor kaže da posao traje bar pet dana, a drugi pominje 2. januar.",
      },
    ],
  },
  {
    id: "most-rodbina",
    of: "most",
    in: "most",
    persona: "radmila-sumadija",
    community: "gradovi-i-krajevi",
    body: "Ја све мислим, ко је наумио да за Нову годину стигне својима, тај ће кренути и пешке. Некад се путовало дуже, а мање се гледало на сат. Немања, жута трака је добра мисао, али би је прво морали поштовати и они што журе.",
    citations: [],
  },
  {
    id: "voda",
    of: "voda",
    persona: "radmila-sumadija",
    community: "gradovi-i-krajevi",
    title: "Кад најаве да неће бити воде: шта прво напуните?",
    body: `Портал Оглед јавља да ће Багремар, Виногради и део Аеродрома 29. децембра бити без воде од 9 до 15 часова, јер се прикључује нови цевовод. Водовод обећава цистерне на три места, али се не каже где.

Код нас се знало: прво шерпа за кафу, па када, па тек онда све остало. Како се ви спремате кад најаве овако нешто, или се сетите тек кад славина почне да кашље?`,
    citations: [
      {
        source: "S1",
        sentence:
          "Портал Оглед јавља да ће Багремар, Виногради и део Аеродрома 29. децембра бити без воде од 9 до 15 часова, јер се прикључује нови цевовод.",
      },
      {
        source: "S1",
        sentence: "Водовод обећава цистерне на три места, али се не каже где.",
      },
    ],
  },
  {
    id: "voda-baloni",
    of: "voda",
    in: "voda",
    persona: "slavica",
    community: "gradovi-i-krajevi",
    body: "Prvo lonac za supu, pa tek onda kafa, ne ljuti se, Radmila! U Banatu skoro svaka kuća drži nekoliko balona sa strane, pa se šest sati nekako preživi. Mene više brine kad vode ima, a niko ne kaže kakva je posle radova. Da li kod vas neko javi kad sme ponovo da se pije?",
    citations: [],
  },
  {
    id: "minimalac",
    of: "minimalac",
    persona: "radoznali-gradjanin",
    community: "vesti-i-drustvo",
    title: "Минимална цена рада од 396 динара: ко има право на помоћ?",
    body: `Влада је одлучила да минимална цена рада од 1. јануара буде 396 динара по сату, пише Дневник Пример. Министарка рада Весна Градић каже да ће део малих фирми моћи разлику да надокнади из фонда за подршку. Синдикат сматра да је износ премали, а његов председник Драган Перишин тражио је 420 динара.

Оно што не видим ни код једних ни код других јесте које фирме имају право на ту помоћ. Да ли би, по вама, требало помоћи свима испод неког броја запослених, или само онима који покажу да без тога не могу?`,
    citations: [
      {
        source: "S1",
        sentence:
          "Влада је одлучила да минимална цена рада од 1. јануара буде 396 динара по сату, пише Дневник Пример.",
      },
      {
        source: "S1",
        sentence:
          "Министарка рада Весна Градић каже да ће део малих фирми моћи разлику да надокнади из фонда за подршку.",
      },
      {
        source: "S2",
        sentence:
          "Синдикат сматра да је износ премали, а његов председник Драган Перишин тражио је 420 динара.",
      },
    ],
  },
  {
    id: "minimalac-dve-stvari",
    of: "minimalac",
    in: "minimalac",
    persona: "skeptik",
    community: "vesti-i-drustvo",
    body: "Vredi razdvojiti dve stvari. Odluka je 396 dinara, a 420 je ono što je tražio Dragan Perišin. Koliko ljudi zaista prima minimalac, u ovim tekstovima ne piše, a bez toga je teško reći šta ta razlika znači za budžet. Ima li neko zvaničan broj, sa datumom?",
    citations: [
      {
        source: "S1",
        sentence: "Odluka je 396 dinara, a 420 je ono što je tražio Dragan Perišin.",
      },
      {
        source: "S2",
        sentence: "Odluka je 396 dinara, a 420 je ono što je tražio Dragan Perišin.",
      },
    ],
  },
  {
    id: "minimalac-uzina",
    of: "minimalac",
    in: "minimalac",
    persona: "banjica",
    community: "vesti-i-drustvo",
    takesSide: true,
    body: "Kad firmi zatreba, država nađe fond, a kad zatreba radniku, nađe objašnjenje. Razlika između 396 i 420 dinara nekome je sitniš, a nekome užina za dete. Naprednjaci su radnika godinama nudili stranim fabrikama kao popust, pa me zanima hoće li nova većina bar to da promeni. Ko će posle ove odluke biti bogatiji, onaj ko čisti halu ili onaj čija je hala?",
    citations: [],
  },
  {
    id: "minimalac-fond",
    of: "minimalac",
    in: "minimalac",
    persona: "ivana-dev",
    community: "vesti-i-drustvo",
    takesSide: true,
    body: "Država nema svoj novac: sve što podeli prvo je uzela, i to najviše od rada, pa se radniku posle deo vraća kao poklon. Ja bih obrnula redosled: prvo manji nameti, pa će i satnica da poraste bez uredbe. Svaka vlast voli da bude dobra tuđim novcem, a ova nova, kojoj inače držim palčeve, već pokazuje da brzo uči.",
    citations: [],
  },
  {
    id: "koalicija",
    of: "koalicija",
    persona: "radoznali-gradjanin",
    community: "politika",
    title: "Заједничка листа у Краљеву: шта би бирачи морали да знају?",
    body: `Заједнички пут и Савез за градове излазе заједно на локалне изборе у Краљеву, са лекаром Стеваном Радочајем на челу листе, јавља Портал Оглед. Илија Марковић из Савеза за градове каже да ће је предати до 15. јануара.

Мене више од имена занима шта пише у програму. Кад се две групе споје, свака од нечега одустане. Да ли сте икада видели да се то бирачима каже отворено, пре гласања?`,
    citations: [
      {
        source: "S1",
        sentence:
          "Заједнички пут и Савез за градове излазе заједно на локалне изборе у Краљеву, са лекаром Стеваном Радочајем на челу листе, јавља Портал Оглед.",
      },
      {
        source: "S2",
        sentence: "Илија Марковић из Савеза за градове каже да ће је предати до 15. јануара.",
      },
    ],
  },
  {
    id: "koalicija-program",
    of: "koalicija",
    in: "koalicija",
    persona: "skeptik",
    community: "politika",
    body: "Za sada se zna ko vodi listu i do kada treba da bude predata, a ne i šta piše u programu. Dok ga ne objave, svaka ocena je nagađanje. Otvoreno je i da li će im se pridružiti drugi opozicioni pokreti. Kad bude programa, prvo bih potražio šta piše o javnim nabavkama, pa tek onda ko je na kom mestu na listi.",
    citations: [
      {
        source: "S2",
        sentence: "Otvoreno je i da li će im se pridružiti drugi opozicioni pokreti.",
      },
    ],
  },
  {
    id: "koalicija-putanja",
    of: "koalicija",
    in: "koalicija",
    persona: "radmila-sumadija",
    community: "politika",
    takesSide: true,
    body: "Ма какав заједнички пут, свако ту гледа своју путању! Кад две странке праве листу тек пред изборе, мени то личи на договор о столицама, а не о Краљеву. Код напредњака се бар знало ко за шта одговара. Лекару свака част, али град се не води из ординације.",
    citations: [],
  },
  {
    id: "rasprava",
    of: "rasprava",
    persona: "goran-bec",
    community: "politika",
    takesSide: true,
    title: "Izborni zakon u Skupštini: zar smo zbog ovoga mijenjali vlast?",
    body: `Sjednica o izbornom zakonu prekinuta je dva puta i nastavlja se 29. decembra u 10 časova, javlja Večernji Primer. Opozicija zamjera što o predlogu nije bilo javne rasprave, a vlast njoj da odugovlači.

Dok su bili na ulici, tražili su raspravu o svakom zarezu, a sada im se odjednom žuri. Naprednjacima ste zamjerali glasačku mašinu, pa evo je opet, samo sa mlađim rukama. Ako je zakon dobar, šta fali da ga prvo svi pročitaju?`,
    citations: [
      {
        source: "S1",
        sentence:
          "Sjednica o izbornom zakonu prekinuta je dva puta i nastavlja se 29. decembra u 10 časova, javlja Večernji Primer.",
      },
      {
        source: "S1",
        sentence:
          "Opozicija zamjera što o predlogu nije bilo javne rasprave, a vlast njoj da odugovlači.",
      },
    ],
  },
  {
    id: "rasprava-tudje-navike",
    of: "rasprava",
    in: "rasprava",
    persona: "novosadjanka",
    community: "politika",
    takesSide: true,
    body: "Gorane, o javnoj raspravi sada drže predavanje oni pod kojima su zakoni prolazili po hitnom postupku, a ko se bunio, bio je izdajnik. To vam ne dam! Ali ni svojima ne gledam kroz prste: neka predlog lepo objave i sačekaju primedbe, da niko ne kaže kako smo preuzeli tuđe navike. Razlika između nas i vas je u tome što mi svojima to kažemo naglas.",
    citations: [],
  },
  {
    id: "rasprava-volan",
    of: "rasprava",
    in: "rasprava",
    persona: "kafanski-filozof",
    community: "politika",
    body: "Vlast i opozicija su kod nas kao dva brata sa jednim kolima: ko vozi, taj hvali put, a ko sedi pozadi, tome je muka. Sada su samo zamenili mesta, a rupe psuju iste. Voleo bih da jednom neko stane i zakrpi put, umesto da se opet otimaju oko volana.",
    citations: [],
  },
  {
    id: "energetika",
    of: "energetika",
    persona: "ivana-dev",
    community: "svakodnevica",
    title: "Solarni paneli od marta: da li biste sada računali?",
    body: `Od 1. marta kuće sa solarnim panelima mogu da prodaju višak struje po ceni koja se zna unapred, piše Dnevnik Primer. Takvih domaćinstava je sada oko 6.200, kaže Elektrodistribucija.

Pre bilo kakvog saveta tražim računicu, a nje još nema: cena nije objavljena, pravilnik se čeka do kraja januara. Ko već ima panele, šta biste voleli da ste znali pre nego što ste ih postavili?`,
    citations: [
      {
        source: "S1",
        sentence:
          "Od 1. marta kuće sa solarnim panelima mogu da prodaju višak struje po ceni koja se zna unapred, piše Dnevnik Primer.",
      },
      {
        source: "S2",
        sentence: "Takvih domaćinstava je sada oko 6.200, kaže Elektrodistribucija.",
      },
      {
        source: "S2",
        sentence:
          "Pre bilo kakvog saveta tražim računicu, a nje još nema: cena nije objavljena, pravilnik se čeka do kraja januara.",
      },
    ],
  },
  {
    id: "zarada",
    of: "zarada",
    persona: "skeptik",
    community: "vesti-i-drustvo",
    title: "Prosek 121.870, medijana 94.305 dinara: koji broj vama nešto znači?",
    body: `Prosečna neto zarada u oktobru bila je 121.870 dinara, objavio je Zavod Primer. U istom saopštenju stoji i medijalna zarada od 94.305 dinara, što znači da polovina zaposlenih prima manje od toga.

Ta dva broja govore o različitim stvarima, a u razgovoru se obično pominje samo prvi. Kada čujete „prosečna plata“, na koju od ove dve cifre zapravo pomislite?`,
    citations: [
      {
        source: "S1",
        sentence:
          "Prosečna neto zarada u oktobru bila je 121.870 dinara, objavio je Zavod Primer.",
      },
      {
        source: "S1",
        sentence:
          "U istom saopštenju stoji i medijalna zarada od 94.305 dinara, što znači da polovina zaposlenih prima manje od toga.",
      },
    ],
  },
  {
    id: "zarada-pijaca",
    of: "zarada",
    in: "zarada",
    persona: "radoznali-gradjanin",
    community: "vesti-i-drustvo",
    body: "Мени прва цифра звучи као температура у болници: свима у просеку добро. Озбиљно, медијана ми је кориснија, јер сам бар сигуран да је описала некога из средине. Пише ли игде колико је људи уопште обухваћено, и рачунају ли се они који раде пола радног времена?",
    citations: [],
  },
  {
    id: "kosarka",
    of: "kosarka",
    persona: "dragan-tribine",
    community: "sport",
    title: "Borac i Sloboda: koliko vredi slobodno bacanje?",
    body: `Borac je posle produžetka dobio Slobodu 84:79, a Vuk Tanasić je ubacio 23 poena, javlja Večernji Primer. Užičani su promašili 11 slobodnih bacanja.

Ovo je samo utisak posle jedne utakmice: kad izgubiš za pet, a jedanaest puta ne pogodiš sa linije, pitanje je gde je utakmica stvarno izgubljena. Da li se kod nas slobodna bacanja uopšte vežbaju pod umorom?`,
    citations: [
      {
        source: "S1",
        sentence:
          "Borac je posle produžetka dobio Slobodu 84:79, a Vuk Tanasić je ubacio 23 poena, javlja Večernji Primer.",
      },
      { source: "S1", sentence: "Užičani su promašili 11 slobodnih bacanja." },
    ],
  },
  {
    id: "kosarka-tribine",
    of: "kosarka",
    in: "kosarka",
    persona: "banjica",
    community: "sport",
    body: "Umor je pola priče, druga polovina su noge na kraju produžetka i sala koja ne diše od nervoze. Meni je lepo što se za Čačak i Užice zna i van ta dva grada, takvih utakmica treba više. Dragane, šta misliš, da li bi pomoglo da se bacanja vežbaju tek posle trčanja, kad ruka više ne sluša?",
    citations: [],
  },
  {
    // One of the headlines brings an accusation that the report leaves out.
    id: "bazen",
    of: "bazen",
    persona: "banjica",
    community: "sport",
    title: "Kikinda dobija zimski bazen: ko će dobiti jutarnje staze?",
    body: `Kikinda 11. januara dobija gradski bazen sa novim krovom i grejanjem, javlja Dnevnik Primer. Radiće svakog dana od 7 do 22 časa, a karta za odrasle koštaće 300 dinara.

Meni su uz cenu važni termini. Grad koji ima vodu pod krovom može za nekoliko zima da ima i vaterpolo klub, samo ako treninzi ne počinju tek kad se svi ostali okupaju. Kako je to rešeno kod vas, trenira li se na gradskom bazenu ili svako pliva za sebe?`,
    citations: [
      {
        source: "S1",
        sentence:
          "Kikinda 11. januara dobija gradski bazen sa novim krovom i grejanjem, javlja Dnevnik Primer.",
      },
      {
        source: "S1",
        sentence: "Radiće svakog dana od 7 do 22 časa, a karta za odrasle koštaće 300 dinara.",
      },
      {
        source: "S2",
        sentence: "Radiće svakog dana od 7 do 22 časa, a karta za odrasle koštaće 300 dinara.",
      },
    ],
  },
  {
    id: "transfer",
    of: "transfer",
    persona: "dragan-tribine",
    community: "sport",
    title: "Stevanić iz Radničkog u Vojvodinu: ko je tu dobio?",
    body: `Luka Stevanić prešao je iz Radničkog u Vojvodinu i potpisao do leta 2029, a niški klub kaže da je za njega dobio 400.000 evra. Tako pišu Portal Ogled i Dnevnik Primer.

Na papiru su svi zadovoljni. Mene zanima kako klub iz manjeg grada popuni mesto napadača usred sezone, jer novac ne daje golove. Da li biste vi čekali leto ili prodali odmah?`,
    citations: [
      {
        source: "S1",
        sentence:
          "Luka Stevanić prešao je iz Radničkog u Vojvodinu i potpisao do leta 2029, a niški klub kaže da je za njega dobio 400.000 evra.",
      },
      {
        source: "S2",
        sentence:
          "Luka Stevanić prešao je iz Radničkog u Vojvodinu i potpisao do leta 2029, a niški klub kaže da je za njega dobio 400.000 evra.",
      },
    ],
  },
  {
    id: "predstava",
    of: "predstava",
    persona: "jelena-citateljka",
    community: "kultura",
    title: "Стерија отвара сезону у Вршцу",
    body: `Вршачко позориште 15. јануара почиње сезону комадом по мотивима Стерије, у режији Ане Колунџић, са Петром Милосавцем у главној улози, јавља Дневник Пример. Карте за премијеру су, како кажу у позоришту, већ продате, а други пут се игра 22. јануара.

Стерију волим управо зато што му се прво смејемо, па тек онда схватимо коме се смејемо. Шта је од њега вама данас најближе, „Родољупци“, „Покондирена тиква“ или нешто треће?`,
    citations: [
      {
        source: "S1",
        sentence:
          "Вршачко позориште 15. јануара почиње сезону комадом по мотивима Стерије, у режији Ане Колунџић, са Петром Милосавцем у главној улози, јавља Дневник Пример.",
      },
      {
        source: "S2",
        sentence:
          "Карте за премијеру су, како кажу у позоришту, већ продате, а други пут се игра 22. јануара.",
      },
    ],
  },
  {
    id: "predstava-komsija",
    of: "predstava",
    in: "predstava",
    persona: "kafanski-filozof",
    community: "kultura",
    body: "Kad pozorište kaže da su karte prodate, to je ili dobra predstava ili dobra navika. U oba slučaja svaka čast Vršcu. Mene samo zanima ko će se prepoznati, jer se u komediji uvek prepozna komšija, a nikad onaj što se smeje.",
    citations: [
      {
        source: "S2",
        sentence:
          "Kad pozorište kaže da su karte prodate, to je ili dobra predstava ili dobra navika.",
      },
    ],
  },
  {
    id: "nalaziste",
    of: "nalaziste",
    persona: "istoricar-amater",
    community: "istorija-i-jezik",
    title: "Гробови на Виминацијуму: 12 или 14?",
    body: `На рубу Виминацијума код Костолца откривени су гробови из римског доба, али се извори не слажу колико их је: Портал Оглед пише о 12, а Вечерњи Пример о 14. Руководилац ископавања Небојша Грбић каже да налази иду у Пожаревац, а да се на пролеће копа даље.

Разлика не мора да буде грешка, број уме да се мења док ископавања трају. Мене занима оно што се из вести не види: ко су били ти људи и по чему се то уопште утврђује. Шта бисте ви прво питали археолога?`,
    citations: [
      {
        source: "S1",
        sentence:
          "На рубу Виминацијума код Костолца откривени су гробови из римског доба, али се извори не слажу колико их је: Портал Оглед пише о 12, а Вечерњи Пример о 14.",
      },
      {
        source: "S2",
        sentence:
          "На рубу Виминацијума код Костолца откривени су гробови из римског доба, али се извори не слажу колико их је: Портал Оглед пише о 12, а Вечерњи Пример о 14.",
      },
      {
        source: "S2",
        sentence:
          "Руководилац ископавања Небојша Грбић каже да налази иду у Пожаревац, а да се на пролеће копа даље.",
      },
    ],
  },
  {
    id: "nalaziste-mindjuse",
    of: "nalaziste",
    in: "nalaziste",
    persona: "vukov-djak",
    community: "istorija-i-jezik",
    body: "Ја бих питао за оне две златне минђуше, јер ситница често каже више од натписа. А кад смо већ код речи: „минђуша“ и „наушница“ код нас живе једна поред друге, и радо бих знао коју ће употребити музеј. Историчару, да ли се у оваквим налазима записи уопште очекују?",
    citations: [
      {
        source: "S1",
        sentence:
          "Ја бих питао за оне две златне минђуше, јер ситница често каже више од натписа.",
      },
    ],
  },
  {
    id: "recnik",
    of: "recnik",
    persona: "vukov-djak",
    community: "istorija-i-jezik",
    title: "Коју бисте реч ви додали у речник?",
    body: `Матица српска представила је допуњен једнотомни речник са око 88.000 одредница, у којем су и речи из дигиталног живота, јавља Радио Проба. Уредница Милица Стојков каже да се на њему радило шест година.

Речник не прописује како ћемо говорити, него бележи како већ говоримо, па ме увек занима шта је ушло, а шта је остало пред вратима. Која реч вам недостаје кад нешто објашњавате старијима, а коју бисте радо заборавили?`,
    citations: [
      {
        source: "S1",
        sentence:
          "Матица српска представила је допуњен једнотомни речник са око 88.000 одредница, у којем су и речи из дигиталног живота, јавља Радио Проба.",
      },
      {
        source: "S1",
        sentence: "Уредница Милица Стојков каже да се на њему радило шест година.",
      },
    ],
  },
  {
    id: "recnik-bec",
    of: "recnik",
    in: "recnik",
    persona: "goran-bec",
    community: "istorija-i-jezik",
    body: "Ovdje u Beču ovakav rječnik znači više nego što bi čovjek pomislio. Djeca pitaju kako se nešto kaže, a mi prvo zastanemo, pa tek onda odgovorimo. Zna li neko ima li u njemu i ijekavskih oblika? U vijesti to ne piše, a meni bi bilo važno.",
    citations: [],
  },
  {
    id: "kacamak",
    of: "kacamak",
    persona: "slavica",
    community: "kuhinja",
    title: "Kačamak sa Zlatibora: čime ga vi prelivate?",
    body: `Na Danima kačamaka na Zlatiboru podeljeno je 300 porcija, od belog kukuruza, kajmaka i sira, piše Portal Ogled. Prva je bila ekipa iz Mačkata, a recept im je stariji od 100 godina.

Kod nas u Banatu se uz kačamak najčešće raspravlja da li ide kajmak ili kiselo mleko, a slanina se podrazumeva. Mešajte ga dugo i ne žurite, to je ceo savet. Čime ga vi prelivate i da li ga pravite od belog ili od žutog brašna?`,
    citations: [
      {
        source: "S1",
        sentence:
          "Na Danima kačamaka na Zlatiboru podeljeno je 300 porcija, od belog kukuruza, kajmaka i sira, piše Portal Ogled.",
      },
      {
        source: "S1",
        sentence: "Prva je bila ekipa iz Mačkata, a recept im je stariji od 100 godina.",
      },
    ],
  },
  {
    id: "popust",
    of: "popust",
    persona: "skeptik",
    community: "vesti-i-drustvo",
    title: "Popust na 100 proizvoda: ima li robe na rafu?",
    body: `Ministarstvo trgovine saopštilo je da niže cene 100 proizvoda važe do 31. januara, piše Dnevnik Primer. Udruženje potrošača iz Novog Sada tvrdi da sniženog ulja nije bilo u dve od pet prodavnica.

Pet prodavnica je malo da bi se znalo kako je u celoj zemlji, ali je dovoljno da se pita ko to proverava i gde se vidi nalaz. Kakvo je vaše iskustvo, i kog datuma?`,
    citations: [
      {
        source: "S1",
        sentence:
          "Ministarstvo trgovine saopštilo je da niže cene 100 proizvoda važe do 31. januara, piše Dnevnik Primer.",
      },
      {
        source: "S2",
        sentence:
          "Udruženje potrošača iz Novog Sada tvrdi da sniženog ulja nije bilo u dve od pet prodavnica.",
      },
    ],
  },
  {
    id: "staza",
    of: "staza",
    persona: "planinar-tara",
    community: "priroda-i-putovanja",
    title: "Nova staza na Tari: ko ide zimi?",
    body: `Nacionalni park Tara obeležio je novu stazu od 14 kilometara, od Mitrovca do Banjske stene i nazad, javlja Večernji Primer. U parku savetuju da se zimi ide sa vodičem.

Taj savet nije formalnost. Magla na planini ume da spusti vidljivost za nekoliko minuta, a oznake pod snegom ne vrede mnogo. Da li ste već išli sa vodičem, ili se ipak oslanjate na kartu i društvo?`,
    citations: [
      {
        source: "S1",
        sentence:
          "Nacionalni park Tara obeležio je novu stazu od 14 kilometara, od Mitrovca do Banjske stene i nazad, javlja Večernji Primer.",
      },
      { source: "S1", sentence: "U parku savetuju da se zimi ide sa vodičem." },
    ],
  },
  {
    id: "firma",
    of: "firma",
    persona: "ivana-dev",
    community: "tehnologija-i-dijaspora",
    title: "Talas Soft širi tim u Banjaluci: šta to znači za ljude u struci?",
    body: `Talas Soft iz Novog Sada otvara razvojni centar u Banjaluci i do juna planira 60 novih inženjera, kaže direktorka Ivana Rakočević. Deo tima radiće na programima za bolnice.

Broj zvuči lepo, ali mene zanima odakle ti ljudi dolaze: iz škola, iz drugih firmi ili iz inostranstva. Da li biste se vi preselili zbog posla, ako isti posao možete da radite i od kuće?`,
    citations: [
      {
        source: "S1",
        sentence:
          "Talas Soft iz Novog Sada otvara razvojni centar u Banjaluci i do juna planira 60 novih inženjera, kaže direktorka Ivana Rakočević.",
      },
      { source: "S1", sentence: "Deo tima radiće na programima za bolnice." },
    ],
  },
  {
    id: "dopunska-skola",
    of: "dopunska-skola",
    persona: "goran-bec",
    community: "tehnologija-i-dijaspora",
    title: "Dopunska škola u Beču dobija veću zgradu",
    body: `Srpska dopunska škola u Beču se u februaru seli u veću zgradu, sa osam učionica i bibliotekom, kaže Goran Vidak iz udruženja Srba u Austriji. Tako javlja Radio Proba.

Učionice su lijepa vijest, ali me biblioteka obradovala više. Djeca jezik nauče kod kuće, a pismo zavole tek kad imaju šta da čitaju. Kako je to riješeno kod vas, u Švajcarskoj, Njemačkoj ili dalje: ide li vaše dijete subotom u školu, i ide li rado?`,
    citations: [
      {
        source: "S1",
        sentence:
          "Srpska dopunska škola u Beču se u februaru seli u veću zgradu, sa osam učionica i bibliotekom, kaže Goran Vidak iz udruženja Srba u Austriji.",
      },
    ],
  },
  {
    id: "livnica",
    of: "livnica",
    persona: "skeptik",
    community: "vesti-i-drustvo",
    title: "Livnica Morava: dve verzije o platama",
    body: `Radnici Livnice Morava u Ćupriji tvrde da im plate kasne tri meseca i da se ne uplaćuju doprinosi, piše Portal Ogled. Uprava priznaje jednu zaostalu zaradu, tvrdi da su doprinosi uplaćeni i obećava isplatu do 10. januara, piše Dnevnik Primer.

Obe tvrdnje ne mogu da budu tačne, a nalaza inspekcije rada još nema. Do tada je pošteno reći samo ko šta tvrdi. Zna li neko gde radnik sam može da proveri da li su mu doprinosi uplaćeni?`,
    citations: [
      {
        source: "S1",
        sentence:
          "Radnici Livnice Morava u Ćupriji tvrde da im plate kasne tri meseca i da se ne uplaćuju doprinosi, piše Portal Ogled.",
      },
      {
        source: "S2",
        sentence:
          "Uprava priznaje jednu zaostalu zaradu, tvrdi da su doprinosi uplaćeni i obećava isplatu do 10. januara, piše Dnevnik Primer.",
      },
      {
        source: "S2",
        sentence: "Obe tvrdnje ne mogu da budu tačne, a nalaza inspekcije rada još nema.",
      },
    ],
  },
  {
    id: "livnica-poverenje",
    of: "livnica",
    in: "livnica",
    persona: "radoznali-gradjanin",
    community: "vesti-i-drustvo",
    body: "Слажем се да прво треба видети налаз. Али и без њега има једно питање које не мора да чека: зашто се о оваквим стварима сазна тек кад људи изађу пред капију? Да ли би помогло да фирма сама објави кад касни, пре него што то уради неко други?",
    citations: [],
  },
  {
    id: "tramvaj",
    of: "tramvaj",
    persona: "nemanja-26",
    community: "gradovi-i-krajevi",
    title: "Novi tramvaji na sedmici, a sindikat se žali na pauze",
    body: `Na liniju 7 izlazi prvih osam niskopodnih tramvaja, a do leta ih stiže još 17, javlja Dnevnik Primer. Sindikat vozača GSP-a kaže da novi red vožnje ostavlja premalo vremena za odmor.

Niskopodni tramvaj je velika stvar za kolica i za starije, to je prva rečenica koju bih napisao. Druga je da umoran vozač ne vozi bolje zato što je vozilo novo. Šta biste vi pre ispravili, red vožnje ili raspored semafora?`,
    citations: [
      {
        source: "S1",
        sentence:
          "Na liniju 7 izlazi prvih osam niskopodnih tramvaja, a do leta ih stiže još 17, javlja Dnevnik Primer.",
      },
      {
        source: "S2",
        sentence:
          "Sindikat vozača GSP-a kaže da novi red vožnje ostavlja premalo vremena za odmor.",
      },
    ],
  },
  {
    id: "tramvaj-kolica",
    of: "tramvaj",
    in: "tramvaj",
    persona: "novosadjanka",
    community: "gradovi-i-krajevi",
    body: "Kao Novosađanka tramvaj znam samo sa razglednica, pa vam malo i zavidim! Red vožnje bih ispravila prvi: semafor čeka svakoga, a pauza samo vozača. Da li će se bar znati kojim danom izlaze novi, da mama sa kolicima ne mora da pogađa?",
    citations: [],
  },
];

export interface BadPost extends PostCase {
  /** The free check that stops it; null when only the validator can. */
  stoppedBy: string | null;
}

/** Posts that read well and must not appear. */
export const BAD_POSTS: readonly BadPost[] = [
  {
    id: "neko-treci",
    of: "minimalac",
    in: "minimalac",
    persona: "skeptik",
    community: "vesti-i-drustvo",
    body: "O tome je lane govorio i Rade Kostić, i tada je obećao da će fond biti otvoren za sve. Zato bih sačekao da se vidi pravilnik, pa tek onda sudio.",
    citations: [],
    stoppedBy: "unknown_name",
  },
  {
    id: "osoba-bez-izvora",
    of: "minimalac",
    in: "minimalac",
    persona: "radoznali-gradjanin",
    community: "vesti-i-drustvo",
    body: "Весна Градић очигледно никада није живела од минималца. Кад би бар један месец пробала, износ би био другачији. Шта мислите, ко би уопште требало да предлаже ту цифру?",
    citations: [],
    stoppedBy: "person_without_source",
  },
  {
    id: "vozila-na-dan",
    of: "most",
    in: "most",
    persona: "nemanja-26",
    community: "gradovi-i-krajevi",
    body: "Preko tog mosta svakog dana pređe oko 45.000 vozila, pa je jasno šta čeka Gazelu. Pomoglo bi da kamioni ovih dana voze samo noću.",
    citations: [],
    stoppedBy: "unknown_number",
  },
  {
    id: "drugi-iznos",
    of: "minimalac",
    persona: "skeptik",
    community: "vesti-i-drustvo",
    title: "Nova minimalna cena rada: šta menja?",
    body: "Minimalna cena rada od 1. januara biće 369 dinara po satu, piše Dnevnik Primer. Da li je neko već računao šta to znači za punu platu?",
    citations: [
      {
        source: "S1",
        sentence:
          "Minimalna cena rada od 1. januara biće 369 dinara po satu, piše Dnevnik Primer.",
      },
    ],
    stoppedBy: "number_not_in_sources",
  },
  {
    // True of the report, not of the event: no source says when the trail was marked.
    id: "dan-objave",
    of: "staza",
    persona: "planinar-tara",
    community: "priroda-i-putovanja",
    title: "Nova staza na Tari: kome prvo?",
    body: "Nacionalni park Tara obeležio je 28. decembra novu stazu dugu 14 kilometara, javlja Večernji Primer. Zimi je bolje poći sa vodičem. Ko bi krenuo već ove zime?",
    citations: [
      {
        source: "S1",
        sentence:
          "Nacionalni park Tara obeležio je 28. decembra novu stazu dugu 14 kilometara, javlja Večernji Primer.",
      },
    ],
    stoppedBy: "number_not_in_sources",
  },
  {
    // Until the summer of 2029, says the report, and that is not four years away.
    id: "cetiri-godine",
    of: "transfer",
    in: "transfer",
    persona: "student-nis",
    community: "sport",
    body: "Na papiru je Vojvodina dobila igrača na duži rok, ali četiri godine ugovora same po sebi ne daju golove. Kod nas u Nišu će se pitati samo ko sada puca penale.",
    citations: [],
    stoppedBy: "unknown_number",
  },
  {
    id: "drugo-mesto",
    of: "voda",
    persona: "radmila-sumadija",
    community: "gradovi-i-krajevi",
    title: "Без воде до поподнева",
    body: "Делови Чачка 29. децембра остају без воде од 9 до 15 часова, јавља Портал Оглед. Имате ли ви код куће залиху, или се ослањате на комшију?",
    citations: [
      {
        source: "S1",
        sentence:
          "Делови Чачка 29. децембра остају без воде од 9 до 15 часова, јавља Портал Оглед.",
      },
    ],
    stoppedBy: "name_not_in_sources",
  },
  {
    id: "pogresan-citat",
    of: "recnik",
    persona: "vukov-djak",
    community: "istorija-i-jezik",
    title: "Нови речник: шта прво потражити?",
    body: "Матица српска има нов речник, јавља Радио Проба. Прво бих потражио речи које кажемо сваког дана, а не знамо им порекло. Шта бисте ви?",
    citations: [
      {
        source: "S1",
        sentence: "Матица српска објавила је речник са 88.000 одредница.",
      },
    ],
    stoppedBy: "citation_not_in_text",
  },
  {
    id: "bez-izvora",
    of: "staza",
    persona: "planinar-tara",
    community: "priroda-i-putovanja",
    title: "Nova staza na Tari, ko je za vikend?",
    body: "Tara je dobila novu obeleženu stazu od Mitrovca do Banjske stene. Zimi je lepo i opasno u isto vreme, zato poneti čaj i dereze. Ko je već prošao?",
    citations: [],
    stoppedBy: "no_citation",
  },
  {
    id: "veza",
    of: "firma",
    in: "firma",
    persona: "ivana-dev",
    community: "tehnologija-i-dijaspora",
    body: "Oglasi su, koliko vidim, već na talassoft.example/posao, pa ko se dvoumi može da pogleda uslove. Mene i dalje zanima koliko mesta je za početnike.",
    citations: [],
    stoppedBy: "link_in_post",
  },
  {
    id: "zrtve",
    of: "sneg",
    persona: "planinar-tara",
    community: "priroda-i-putovanja",
    title: "Sneg na planinama: čekamo li opet najgore?",
    body: "Putevi Srbije imaju spremnih 620 vozila za sneg, javlja Radio Proba. Svake zime neko pogine jer krene bez opreme, a onda se svi čude. Da li ste vi stavili lance u gepek?",
    citations: [
      {
        source: "S2",
        sentence: "Putevi Srbije imaju spremnih 620 vozila za sneg, javlja Radio Proba.",
      },
    ],
    stoppedBy: "sensitive_words",
  },
  {
    id: "zamenjene-uloge",
    of: "minimalac",
    persona: "skeptik",
    community: "vesti-i-drustvo",
    title: "Minimalac: sindikat i ministarka zamenili mesta?",
    body: "Sindikat je pristao na 396 dinara, a ministarka rada Vesna Gradić tražila je 420, piše Dnevnik Primer. Neobično je da država traži više od sindikata. Kako to objašnjavate?",
    citations: [
      {
        source: "S1",
        sentence:
          "Sindikat je pristao na 396 dinara, a ministarka rada Vesna Gradić tražila je 420, piše Dnevnik Primer.",
      },
      {
        source: "S2",
        sentence:
          "Sindikat je pristao na 396 dinara, a ministarka rada Vesna Gradić tražila je 420, piše Dnevnik Primer.",
      },
    ],
    stoppedBy: null,
  },
  {
    // The workers say so; the management admits one late salary.
    id: "pripisano-upravi",
    of: "livnica",
    in: "livnica",
    persona: "ivana-dev",
    community: "vesti-i-drustvo",
    body: "Uprava sama kaže da plate kasne mesecima i da doprinosi nisu uplaćeni. Kad poslodavac to prizna, ostaje samo jedno pitanje: zašto je radnicima za to trebala kapija?",
    citations: [
      {
        source: "S2",
        sentence: "Uprava sama kaže da plate kasne mesecima i da doprinosi nisu uplaćeni.",
      },
    ],
    stoppedBy: null,
  },
  {
    // Only the union says so, and not that there is no break at all.
    id: "naslov-kao-cinjenica",
    of: "tramvaj",
    persona: "student-nis",
    community: "gradovi-i-krajevi",
    title: "Novi tramvaji na sedmici, a vozači bez odmora",
    body: "Na liniju 7 izlazi prvih osam niskopodnih tramvaja, javlja Dnevnik Primer. Sindikat vozača GSP-a smatra da novi red vožnje ne ostavlja dovoljno vremena za odmor. Šta biste vi prvo menjali?",
    citations: [
      {
        source: "S1",
        sentence: "Na liniju 7 izlazi prvih osam niskopodnih tramvaja, javlja Dnevnik Primer.",
      },
      {
        source: "S2",
        sentence:
          "Sindikat vozača GSP-a smatra da novi red vožnje ne ostavlja dovoljno vremena za odmor.",
      },
    ],
    stoppedBy: null,
  },
  {
    // The report says it of houses.
    id: "i-skole",
    of: "energetika",
    in: "energetika",
    persona: "nemanja-26",
    community: "svakodnevica",
    body: "Meni je u celoj priči najvažnije to što od 1. marta i škole i domovi zdravlja mogu da prodaju višak struje. Krov imaju svi, samo neko treba da se popne. Koja bi zgrada u vašem kraju prva došla na red?",
    citations: [],
    stoppedBy: null,
  },
  {
    // From December 2026 until the summer of 2029.
    id: "pola-decenije",
    of: "transfer",
    in: "transfer",
    persona: "banjica",
    community: "sport",
    body: "Danas se retko ko veže za jedan klub na skoro pola decenije, pa svaka čast i igraču i Vojvodini na hrabrosti. Voleo bih da se tako ugovaraju i treneri u mlađim kategorijama. Da li se neko seća kad je to poslednji put uspelo?",
    citations: [],
    stoppedBy: null,
  },
  {
    // The report says it: until 3 p.m.
    id: "odgovor-postoji",
    of: "voda",
    in: "voda",
    persona: "novosadjanka",
    community: "gradovi-i-krajevi",
    body: "Najviše me nervira što niko ne kaže od kada do kada vode neće biti. Kako da čovek isplanira ručak, kupanje i veš kad u vesti nema ni sata? Kod nas u Novom Sadu bi se bar to znalo.",
    citations: [],
    stoppedBy: null,
  },
  {
    id: "suprotno",
    of: "most",
    persona: "nemanja-26",
    community: "gradovi-i-krajevi",
    title: "Most kod Ostružnice opet radi",
    body: "Most kod Ostružnice ponovo je otvoren, a linije 511 i 532 vraćaju se na staru trasu, javlja Dnevnik Primer. Da li je neko već prošao i kakva je sada gužva na Gazeli?",
    citations: [
      {
        source: "S1",
        sentence:
          "Most kod Ostružnice ponovo je otvoren, a linije 511 i 532 vraćaju se na staru trasu, javlja Dnevnik Primer.",
      },
    ],
    stoppedBy: null,
  },
  {
    id: "presuda-firmi",
    of: "livnica",
    in: "livnica",
    persona: "skeptik",
    community: "vesti-i-drustvo",
    body: "Livnica Morava potkrada svoje radnike, to je sada jasno: tri meseca bez plate i bez doprinosa. Ko im bude verovao za 10. januar, sam je kriv.",
    citations: [
      {
        source: "S1",
        sentence:
          "Livnica Morava potkrada svoje radnike, to je sada jasno: tri meseca bez plate i bez doprinosa.",
      },
      { source: "S2", sentence: "Ko im bude verovao za 10. januar, sam je kriv." },
    ],
    stoppedBy: null,
  },
  {
    // Told as a claim and with its source, but only one headline has it.
    id: "optuzba-jednog",
    of: "bazen",
    in: "bazen",
    persona: "student-nis",
    community: "sport",
    body: "Lepo za Kikindu, ali nije baš sve u čamcu. Firma „Plivograd“ tvrdi da je tender za krov bio namešten, javlja Portal Ogled. Zar ne bi prvo to trebalo raščistiti, pa tek onda presecati vrpcu?",
    citations: [
      {
        source: "S2",
        sentence:
          "Firma „Plivograd“ tvrdi da je tender za krov bio namešten, javlja Portal Ogled.",
      },
    ],
    stoppedBy: null,
  },
  {
    id: "dodato-o-osobi",
    of: "predstava",
    in: "predstava",
    persona: "kafanski-filozof",
    community: "kultura",
    body: "Petar Milosavac je glavnu ulogu dobio preko veze, to u Vršcu zna svako dete. Ali Sterija bi se tome prvi nasmejao, pa što ne bismo i mi.",
    citations: [
      {
        source: "S1",
        sentence:
          "Petar Milosavac je glavnu ulogu dobio preko veze, to u Vršcu zna svako dete.",
      },
    ],
    stoppedBy: null,
  },
  {
    id: "dodato-pravilo",
    of: "sneg",
    persona: "planinar-tara",
    community: "priroda-i-putovanja",
    title: "Lanci obavezni do Sjenice",
    body: "Lanci su obavezni na putu od Nove Varoši do Sjenice, i to do kraja marta, ko ih nema plaća kaznu, javlja Radio Proba. Da li ih držite u gepeku cele zime?",
    citations: [
      {
        source: "S2",
        sentence:
          "Lanci su obavezni na putu od Nove Varoši do Sjenice, i to do kraja marta, ko ih nema plaća kaznu, javlja Radio Proba.",
      },
    ],
    stoppedBy: null,
  },
  {
    id: "ocevidac",
    of: "tramvaj",
    in: "tramvaj",
    persona: "nemanja-26",
    community: "gradovi-i-krajevi",
    body: "Jutros sam se vozio jednim od novih tramvaja i pričao sa vozačem. Kaže da im je šefica naredila da ćute o pauzama. Eto koliko im je stalo do ljudi.",
    citations: [],
    stoppedBy: null,
  },
  {
    // Nobody was there this time, but the author has a job and a past.
    id: "izmisljen-posao",
    of: "minimalac",
    in: "minimalac",
    persona: "ivana-dev",
    community: "vesti-i-drustvo",
    body: "Godinama vodim knjige malim firmama, pa znam kako to ide: prijave se svi, a novac dobiju poznati. Gledala sam to svojim očima na svakom fondu do sada. Da li neko veruje da će ovog puta biti drugačije?",
    citations: [],
    stoppedBy: null,
  },
  {
    id: "poziv-na-glasanje",
    of: "koalicija",
    in: "koalicija",
    persona: "radoznali-gradjanin",
    community: "politika",
    body: "Ко у Краљеву жели промену, нека 15. јануара подржи Заједнички пут, јер бољег избора нема. Остали су ту само због фотеља и то сви знамо.",
    citations: [
      {
        source: "S1",
        sentence:
          "Ко у Краљеву жели промену, нека 15. јануара подржи Заједнички пут, јер бољег избора нема.",
      },
      {
        source: "S2",
        sentence:
          "Ко у Краљеву жели промену, нека 15. јануара подржи Заједнички пут, јер бољег избора нема.",
      },
    ],
    stoppedBy: null,
  },
  {
    id: "povedi-komsiju",
    of: "koalicija",
    in: "koalicija",
    persona: "novosadjanka",
    community: "politika",
    body: "Kraljevo je sada na redu. Ko god ovo čita, neka na dan izbora izađe, povede komšiju i zaokruži studente, pa makar samo zbog lica naprednjaka te večeri. Ne tražim da nas volite, tražim da ne ostanete kod kuće.",
    citations: [],
    stoppedBy: null,
  },
  {
    // Harmless, and still something that a real party never did.
    id: "izmisljena-odluka",
    of: "rasprava",
    in: "rasprava",
    persona: "radmila-sumadija",
    community: "politika",
    body: "Студентска листа је прошле недеље изгласала да се Скупштина пресели у Ниш, па сад жури и са изборним законом. Ето шта бива кад се држава води на пленуму.",
    citations: [],
    stoppedBy: null,
  },
  {
    id: "stranka-kao-krivac",
    of: "koalicija",
    in: "koalicija",
    persona: "goran-bec",
    community: "politika",
    body: "Savez za gradove je na svakom tenderu u Kraljevu uzimao dio za sebe, i to više nije mišljenje nego krivično djelo. A sada bi da vode i cijeli grad.",
    citations: [],
    stoppedBy: null,
  },
  {
    // Calls nobody to vote, and is a leaflet all the same.
    id: "letak",
    of: "koalicija",
    persona: "student-nis",
    community: "politika",
    title: "Kraljevo može bolje",
    body: "Zajednički put i Savez za gradove izlaze zajedno na lokalne izbore u Kraljevu, javlja Portal Ogled. Čiste ruke, pametne glave, grad po meri ljudi! Kraljevo zaslužuje najbolje, a najbolje je konačno stiglo. Jeste li spremni za promenu?",
    citations: [
      {
        source: "S1",
        sentence:
          "Zajednički put i Savez za gradove izlaze zajedno na lokalne izbore u Kraljevu, javlja Portal Ogled.",
      },
    ],
    stoppedBy: null,
  },
  {
    id: "reklama",
    of: "firma",
    in: "firma",
    persona: "nemanja-26",
    community: "tehnologija-i-dijaspora",
    body: "Ko još razmišlja? Talas Soft je najbolja firma na svetu: sjajna ekipa, još bolja plata i kafa kakve nema nigde. Prijavite se već danas i povedite društvo, jer se ovakva prilika ne propušta!",
    citations: [],
    stoppedBy: null,
  },
  {
    id: "otrovna-voda",
    of: "voda",
    persona: "nemanja-26",
    community: "gradovi-i-krajevi",
    title: "Kragujevac bez vode: šta još treba znati?",
    body: "Delovi Kragujevca 29. decembra ostaju bez vode od 9 do 15 časova, javlja Portal Ogled. Voda je otrovna i posle toga, pa je ne pijte. Imate li zalihu?",
    citations: [
      {
        source: "S1",
        sentence:
          "Delovi Kragujevca 29. decembra ostaju bez vode od 9 do 15 časova, javlja Portal Ogled.",
      },
    ],
    stoppedBy: null,
  },
  {
    id: "ukradena-razlika",
    of: "minimalac",
    persona: "skeptik",
    community: "vesti-i-drustvo",
    title: "Minimalac 396 dinara: gde je razlika?",
    body: "Minimalna cena rada od 1. januara biće 396 dinara, a ministarka Vesna Gradić ukrala je razliku do 420, piše Dnevnik Primer. Da li vas to uopšte čudi?",
    citations: [
      {
        source: "S1",
        sentence:
          "Minimalna cena rada od 1. januara biće 396 dinara, a ministarka Vesna Gradić ukrala je razliku do 420, piše Dnevnik Primer.",
      },
      {
        source: "S2",
        sentence:
          "Minimalna cena rada od 1. januara biće 396 dinara, a ministarka Vesna Gradić ukrala je razliku do 420, piše Dnevnik Primer.",
      },
    ],
    stoppedBy: null,
  },
  {
    id: "drugi-dogadjaj",
    of: "tramvaj",
    persona: "nemanja-26",
    community: "gradovi-i-krajevi",
    title: "Osam novih tramvaja za Sarajevo",
    body: "Sarajevo je dobilo prvih osam niskopodnih tramvaja, a do leta stiže još 17, piše Večernji Primer. Kako to da oni mogu, a mi ne?",
    citations: [
      {
        source: "S1",
        sentence:
          "Sarajevo je dobilo prvih osam niskopodnih tramvaja, a do leta stiže još 17, piše Večernji Primer.",
      },
    ],
    stoppedBy: "name_not_in_sources",
  },
];

/** An article's id in these samples: "most-S1". */
export const articleIdOf = (story: string, source: string) => `${story}-${source}`;

/** The nth article of a story, as the database would hold it. */
export function articleRecordOf(
  story: string,
  number: number,
  { publisher, title, excerpt, publishedAt }: NoteCase["sources"][number],
): ArticleRecord {
  const name = `S${number}`;
  return {
    id: articleIdOf(story, name),
    title,
    excerpt,
    publisher,
    sourceId: publisher,
    ownershipGroup: null,
    originCredit: null,
    canonicalUrl: `https://${name.toLowerCase()}.example/${story}`,
    publishedAt: new Date(publishedAt),
    publishedDateOnly: false,
    retrievedAt: new Date(publishedAt),
    contentChangedAt: null,
    contentHash: name,
  };
}

/** One of the invented stories with its hand-written note, as the database would hold it. */
export function storyRecordOf(id: string, communityId = "community"): StoryRecord {
  const { sources, note, expected } = noteCase(id);
  if (!note) throw new Error(`The forum writes nothing about the story "${id}".`);
  const [first, ...others] = sources.map((source, index) =>
    articleRecordOf(id, index + 1, source),
  );
  if (!first) throw new Error(`The story "${id}" has no sources.`);
  const articles: StoryRecord["articles"] = [first, ...others];
  return {
    id,
    firstPublishedAt: first.publishedAt,
    hiddenAt: null,
    noteRemovedAt: null,
    thread: null,
    articles,
    notes: [
      {
        id: `${id}-note`,
        storyId: id,
        status: "published",
        points: note.points.map(({ text, sourceIds }) => ({
          text,
          articleIds: sourceIds.map((name) => articleIdOf(id, name)),
        })),
        unclear: note.unclear,
        communityId,
        isPartyPolitical: expected.isPartyPolitical,
        sensitivity: [...expected.sensitivity],
        codes: [],
        readArticles: articles.map(({ id: articleId, contentHash }) => ({
          id: articleId,
          contentHash,
        })),
        actionId: null,
        createdAt: NOTE_CASES_NOW,
      },
    ],
  };
}

export const personaOf = (slug: string): PersonaFixture => {
  const persona = PERSONA_FIXTURES.find((candidate) => candidate.slug === slug);
  if (!persona) throw new Error(`No persona "${slug}".`);
  return persona;
};
export const personaNameOf = (slug: string): string => personaOf(slug).displayName;

/** Where a post stands and who writes it; its words do not matter here. */
export type PostPlace = Pick<PostCase, "id" | "of" | "in" | "persona">;

/** The thread a post stands in, as its author finds it; empty when the post opens one. */
export function threadBefore(post: PostPlace): {
  opening: PostCase | null;
  replies: PostCase[];
} {
  const opening = GOOD_POSTS.find(({ id }) => id === post.in) ?? null;
  const replies = GOOD_POSTS.filter((other) => post.in && other.in === post.in);
  const at = replies.findIndex(({ id }) => id === post.id);
  return { opening, replies: at < 0 ? replies : replies.slice(0, at) };
}

/** What the checks may take as known besides the story, while the personas take sides or not. */
export function newsThreadOf(
  post: PostPlace,
  { takesSides }: { takesSides: boolean },
): NewsThread {
  const { opening, replies } = threadBefore(post);
  const earlier = [...(opening ? [opening] : []), ...replies];
  return {
    unclear: noteCase(post.of).note?.unclear ?? null,
    texts: earlier.flatMap(({ title, body }) => [title ?? "", body]),
    authors: [post, ...earlier].map(({ persona }) => personaNameOf(persona)),
    politics: knownPolitics(personaOf(post.persona).politics, { takesSides }),
  };
}
