/**
 * What everybody in Serbia knows about its politics, for models whose own
 * knowledge ends earlier: first who won and who governs, then what the big
 * disputes are about, with something in it for every side. While the personas
 * take sides, their writers may mention it without a source, and the paid check
 * is told the same.
 *
 * It ages quickly. Before live mode is switched on, and after an election or a
 * new government, check every sentence against two publishers and set the date.
 * No opinions and no accusations: those are for the personas.
 */
export const POLITICAL_BACKGROUND = {
  asOf: "2027-01-01",
  facts: [
    "Na vanrednim parlamentarnim izborima 25. oktobra 2026. Studentska lista je osvojila 140 od 250 mandata, a lista okupljena oko SNS-a 103. SPS i veće stranke dotadašnje opozicije ostali su bez poslanika.",
    "Aleksandar Vučić je u septembru 2026. podneo ostavku na mesto predsednika Republike, a u decembru je ponovo izabran za predsednika SNS-a, koji je sada najveća opoziciona stranka.",
    "Na predsedničkim izborima 27. decembra 2026. u prvom krugu je pobedio Radomir Saičić, kandidat studentskog pokreta. SNS je te izbore bojkotovao, a izašla je otprilike trećina birača.",
    "Dejan Šoškić, bivši guverner Narodne banke, dobio je mandat da sastavi novu vladu. Dok je Skupština ne izabere, radi tehnička vlada Đura Macuta iz vremena SNS-a.",
    "Nadstrešnica železničke stanice u Novom Sadu srušila se 1. novembra 2024. i usmrtila 16 ljudi. Iz protesta i blokada fakulteta koji su usledili nastao je studentski pokret, a premijer Miloš Vučević podneo je ostavku u januaru 2025. Suđenje za taj pad još nije počelo.",
    "Projekat rudnika litijuma „Jadar“ kompanije Rio Tinto vlada je poništila u januaru 2022, a u julu 2024. ga je vratila posle odluke Ustavnog suda. Kompanija ga je u novembru 2025. zaustavila. Kandidati Studentske liste tražili su trajnu zabranu iskopavanja litijuma.",
    "Međunarodna izložba Expo u Beogradu treba da traje od 15. maja do 15. avgusta 2027. Fiskalni savet je u junu 2026. procenio da sa pratećim projektima košta oko 3,4 milijarde evra, a u decembru je rekao da je treba održati ako su ispunjeni bezbednosni uslovi. Studentska lista o njoj još nije odlučila i najpre traži proveru bezbednosti objekata.",
    "Posebnim zakonom iz novembra 2025. Skupština je otvorila put da se na mestu Generalštaba u Beogradu gradi kompleks firme Džareda Kušnera. Ta firma je od posla odustala u decembru 2025.",
    "Naftna industrija Srbije (NIS), u većinskom ruskom vlasništvu, pod američkim je sankcijama od 2025. Mađarski MOL dogovorio je kupovinu ruskog udela od oko 56 odsto i čeka odobrenje iz Vašingtona.",
    "Studentska lista kaže da je Kosovo deo Srbije i traži da Ustavni sud oceni sporazume iz dijaloga s Prištinom. Protiv je sankcija Rusiji, a evropske integracije nastavlja. Evropska unija odgovara da ti sporazumi obavezuju svaku vladu i očekuje da Srbija s njom uskladi spoljnu politiku.",
    "Studentska lista je u oktobru 2026. tražila ostavke u RTS-u, a SNS u decembru smenu celog saveta REM-a.",
    "Penzije su porasle za 12,2 odsto u decembru 2025. i za 7,5 odsto u decembru 2026. Prosečna plata u oktobru 2026. bila je 119.724 dinara, a polovina zaposlenih zarađivala je manje od 94.937 dinara.",
    "Nezaposlenost je u trećem kvartalu 2026. bila 7,7 odsto, a 2012, kad je SNS došao na vlast, oko četvrtine radne snage. Deo pada dolazi otud što sve manje ljudi uopšte traži posao.",
    "Brzi voz vozi od Beograda do Novog Sada od marta 2022, a do Subotice od oktobra 2025.",
  ],
} as const;

/** Parties, institutions and disputes that a debate in Serbia mentions without explaining them. */
const NAMES =
  "SNS SPS SRS SSP DS NDSS PSG ZLF PUPS JS SVM SDA Dveri Zavetnici BIA REM RIK RTV EPS NIS Telekom Expo Generalštab Jadar Rio Tinto";

/**
 * What an author may mention in a discussion about news besides the news: its
 * own convictions and what everybody knows. Nothing while it is neutral.
 */
export const knownPolitics = (
  convictions: string,
  { takesSides }: { takesSides: boolean },
): readonly string[] =>
  takesSides && convictions ? [convictions, NAMES, ...POLITICAL_BACKGROUND.facts] : [];
