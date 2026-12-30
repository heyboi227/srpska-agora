/**
 * What everybody in Serbia knows about its politics, for models whose own
 * knowledge ends earlier. While the personas take sides, their writers may
 * mention it without a source, and the paid check is told the same.
 *
 * It ages quickly. Before live mode is switched on, and after an election or a
 * new government, check every sentence against two publishers and set the date.
 * No opinions and no accusations: those are for the personas.
 */
export const POLITICAL_BACKGROUND = {
  asOf: "2026-12-30",
  facts: [
    "Na vanrednim parlamentarnim izborima 25. oktobra 2026. Studentska lista je osvojila 140 od 250 mandata, a lista okupljena oko SNS-a 103. SPS i veće stranke dotadašnje opozicije ostali su bez poslanika.",
    "Aleksandar Vučić je u septembru 2026. podneo ostavku na mesto predsednika Republike, a u decembru je ponovo izabran za predsednika SNS-a, koji je sada najveća opoziciona stranka.",
    "Na predsedničkim izborima 27. decembra 2026. u prvom krugu je pobedio Radomir Saičić, kandidat studentskog pokreta. SNS je te izbore bojkotovao, a izašla je otprilike trećina birača.",
    "Dejan Šoškić, bivši guverner Narodne banke, dobio je mandat da sastavi novu vladu. Dok je Skupština ne izabere, radi tehnička vlada Đura Macuta iz vremena SNS-a.",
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
