/**
 * What the news area may honestly claim. The state comes only from facts in the
 * database: which publishers are on, whether reading is on, and when it last
 * worked.
 */

export type NewsState = "demo" | "off" | "waiting" | "failing" | "stale" | "quiet" | "fresh";

export interface NewsFacts {
  readFeeds: boolean;
  enabledSources: number;
  /** Sources that are on and whose latest read failed. */
  failingSources: number;
  /** The latest successful read of a source that is on now. */
  lastSuccessAt: Date | null;
  freshHeadlines: number;
  pollMinutes: number;
  now: Date;
}

const MINUTE = 60_000;
/** Reading this late cannot be a normal pause between two reads. */
const STALE_AFTER_POLLS = 4;

export function newsState(facts: NewsFacts): NewsState {
  if (facts.enabledSources === 0) return "demo";
  if (!facts.readFeeds) return "off";
  if (!facts.lastSuccessAt) return facts.failingSources > 0 ? "failing" : "waiting";
  const age = facts.now.getTime() - facts.lastSuccessAt.getTime();
  if (age > STALE_AFTER_POLLS * facts.pollMinutes * MINUTE) return "stale";
  return facts.freshHeadlines === 0 ? "quiet" : "fresh";
}

/** The sentence shown above the headlines, or null when they speak for themselves. */
export function newsNotice(state: NewsState, freshnessHours: number): string | null {
  switch (state) {
    case "demo":
      return "Izvori vesti nisu konfigurisani. Prikazani članci su demonstracioni podaci (fiksture), a ne stvarne vesti.";
    case "off":
      return "Čitanje vesti je trenutno isključeno.";
    case "waiting":
      return "Izvori su uključeni, ali prvo čitanje još nije završeno.";
    case "failing":
      return "Uključeni izvori još nisu uspešno pročitani. Razlog piše na stranici o izvorima.";
    case "stale":
      return "Izvori već neko vreme nisu uspešno pročitani, pa ovde možda nedostaju novije vesti.";
    case "quiet":
      return `Uključeni izvori nemaju vesti objavljene u poslednja ${freshnessHours} h.`;
    case "fresh":
      return null;
  }
}
