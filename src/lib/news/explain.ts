import { pluralSr } from "@/lib/utils";
import type { RejectReason, SkipReason } from "./items";
import type { NoteState } from "./note-state";
import type { ReadingObstacle } from "./registry";
import type { Sensitivity } from "./sensitivity";

/** Serbian explanations for readers and the administrator; the codes stay in the database. */

const ERROR_EXPLANATIONS: Record<string, string> = {
  timeout: "Sajt izdavača nije odgovorio na vreme.",
  network: "Veza sa sajtom izdavača nije uspela.",
  dns: "Adresa sajta izdavača trenutno ne može da se pronađe.",
  tls: "Sigurnosni sertifikat sajta izdavača nije ispravan.",
  blocked_url: "Adresa kanala nije dozvoljena.",
  blocked_address: "Adresa kanala vodi van javnog interneta, pa je čitanje odbijeno.",
  bad_redirect: "Kanal preusmerava van sajta izdavača, pa je čitanje odbijeno.",
  too_many_redirects: "Kanal previše puta preusmerava na drugu adresu.",
  too_large: "Kanal je veći nego što forum čita.",
  bad_encoding: "Zapis slova u kanalu ne može da se pročita.",
  robots_disallowed: "Izdavač u datoteci robots.txt ne dozvoljava automatsko čitanje kanala.",
  robots_unreachable:
    "Datoteka robots.txt trenutno nije dostupna, pa forum ne pretpostavlja da sme da čita.",
  not_a_feed: "Na adresi kanala više nije kanal vesti.",
  empty_feed: "Kanal je prazan.",
  no_usable_items: "Nijedna stavka u kanalu nema i ispravan datum, i vezu, i naslov.",
  internal: "Čitanje je prekinuto zbog greške na strani foruma.",
};

export function explainFeedError(code: string): string {
  const known = ERROR_EXPLANATIONS[code];
  if (known) return known;
  const status = /^http_(\d{3})$/.exec(code)?.[1];
  if (status === "404" || status === "410") return "Kanal više ne postoji na staroj adresi.";
  if (status === "401" || status === "403") return "Izdavač je odbio čitanje kanala.";
  if (status === "429") return "Izdavač traži ređe čitanje kanala.";
  if (status?.startsWith("5")) return "Server izdavača je prijavio grešku.";
  if (status) return `Server izdavača je odgovorio neočekivano (status ${status}).`;
  return "Čitanje nije uspelo iz razloga koji nije posebno opisan.";
}

const OBSTACLE_LABELS: Record<ReadingObstacle, string> = {
  fixture: "izmišljen izvor",
  no_feed: "nema kanal",
  unavailable: "ne čita se",
  permission_needed: "čeka saglasnost",
};

export const obstacleLabel = (obstacle: ReadingObstacle): string => OBSTACLE_LABELS[obstacle];

export const REASON_LABELS: Record<RejectReason | SkipReason, string> = {
  no_date: "bez ispravnog datuma",
  future_date: "datum u budućnosti",
  bad_link: "veza van sajta izdavača",
  bad_encoding: "pogrešan zapis slova",
  bad_title: "neupotrebljiv naslov",
  language: "nije na srpskom",
  not_news: "nije vest (oglas, kviz, kolumna)",
  repeated: "ponovljeno u kanalu",
  over_limit: "preko granice po čitanju",
  too_old: "prestaro",
  duplicate: "već sačuvano",
};

/** "bez ispravnog datuma: 3, prestaro: 12", or an empty string. */
export function describeReasons(reasons: Record<string, number>): string {
  return Object.entries(reasons)
    .filter(([, count]) => count > 0)
    .map(([reason, count]) => {
      const label = (REASON_LABELS as Record<string, string>)[reason] ?? reason;
      return `${label}: ${count}`;
    })
    .join(", ");
}

/** Who carries a story: "jedan izvor", "2 nezavisna izvora", "2 izdavača, isto poreklo". */
export function describeCoverage(story: {
  publishers: number;
  independentSources: number;
}): string {
  const { publishers, independentSources } = story;
  if (publishers === 1) return "jedan izvor";
  const published = pluralSr(publishers, "izdavač", "izdavača", "izdavača");
  if (independentSources === 1) return `${published}, isto poreklo`;
  const independent = pluralSr(
    independentSources,
    "nezavisan izvor",
    "nezavisna izvora",
    "nezavisnih izvora",
  );
  return independentSources === publishers ? independent : `${published}, ${independent}`;
}

const SENSITIVITY_LABELS: Record<Sensitivity, string> = {
  victims: "stradali, povređeni ili nestali",
  children: "deca",
  suicide: "samoubistvo",
  private_health: "zdravlje privatne osobe",
  accused: "osumnjičeni ili optuženi",
  accusation: "optužba iz samo jednog izvora",
};

/** Why a story has no note although it is not waiting for its first one. */
export function explainMissingNote(
  state: Exclude<NoteState, { kind: "shown" | "missing" }>,
): string {
  switch (state.kind) {
    case "headline":
      return `Ostaje samo naslov: ${state.reasons.map((reason) => SENSITIVITY_LABELS[reason]).join("; ")}.`;
    case "rejected":
      return "Nacrt beleške nije prošao proveru.";
    case "removed":
      return "Beleška je uklonjena, a nova se ne piše.";
    case "outdated":
      return "Izdavač je promenio tekst, pa je beleška povučena.";
  }
}
