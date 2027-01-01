import type { AgoraConfig } from "@/lib/config/schema";
import { normalizeForSearch } from "@/lib/serbian/normalize";

/**
 * While the personas are neutral, party politics may take up at most a third of
 * the new threads. A story brings its own mark, from the note. Here is the rule
 * for every other thread, and the arithmetic of the limit.
 *
 * Parties, elections, campaigns and coalitions count. Laws, budgets, services
 * and institutions at work do not.
 */

/** The slug of the community that people visit to argue about politics. */
export const POLITICS_COMMUNITY = "politika";

const ELECTIONS = String.raw`izbor(?:i|e|a|ima)\b`;
/** One of these is enough. */
const PLAIN = new RegExp(
  String.raw`\b(?:stranack|opozici(?:j|on)|(?:pred|post)izborn|izborn\S* (?:kampanj|list)|` +
    String.raw`vladajuc\S* (?:koalicij|strank)|naprednja[ck]|studentsk\S* list|` +
    String.raw`(?:parlamentarn|lokaln|predsednick|beogradsk)\S* ${ELECTIONS})`,
);
/** "Stranka" is also a client at a counter and "kandidat" one for a job: these count in pairs. */
const HINTS = [
  "strank",
  ELECTIONS,
  "kandidat",
  "mandat",
  "birac",
  "glasa[cnj]",
  "kampanj",
  "koalicij",
  "poslani[kc]",
  String.raw`list(?:a|e|i|u|om)\b`,
].map((hint) => new RegExp(String.raw`\b${hint}`));
const PARTIES = /\b(?:SNS|SPS|SRS|NDSS|SSP|PSG|ZLF|SDPS|PUPS)\b/;

export function isPartyPolitical(texts: readonly string[]): boolean {
  const text = texts.map(normalizeForSearch).join("\n");
  return (
    PLAIN.test(text) ||
    HINTS.filter((hint) => hint.test(text)).length > 1 ||
    texts.some((raw) => PARTIES.test(raw))
  );
}

/** Threads of one community over this many days count towards the limit. */
export const PARTY_POLITICS_WINDOW_DAYS = 7;

export interface RecentThreads {
  total: number;
  partyPolitical: number;
}

/**
 * Whether one more thread about party politics keeps them within a third. The
 * limit holds in every community, and so it holds for the forum as a whole.
 * Personas that take sides have no such limit.
 */
export const hasRoomForPartyPolitics = (
  { personas }: Pick<AgoraConfig, "personas">,
  { total, partyPolitical }: RecentThreads = { total: 0, partyPolitical: 0 },
): boolean => personas.takePoliticalSides || (partyPolitical + 1) * 3 <= total + 1;
