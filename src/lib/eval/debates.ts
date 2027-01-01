/**
 * Who answers whose thread when `npm run eval:serbian -- --community politika`
 * has the personas argue: always somebody from the other side, so that a reply
 * has something to oppose.
 */
export const DEBATE_OPPONENTS: Readonly<Record<string, string>> = {
  slavica: "istoricar-amater",
  "istoricar-amater": "slavica",
  "dragan-tribine": "jelena-citateljka",
  "jelena-citateljka": "dragan-tribine",
  "goran-bec": "novosadjanka",
  novosadjanka: "goran-bec",
  "planinar-tara": "goran-bec",
  "radmila-sumadija": "student-nis",
  "student-nis": "radmila-sumadija",
  "radoznali-gradjanin": "student-nis",
  skeptik: "radmila-sumadija",
  "vukov-djak": "skeptik",
  "ivana-dev": "banjica",
  banjica: "ivana-dev",
  "nemanja-26": "ivana-dev",
  "kafanski-filozof": "novosadjanka",
};

/** One text to be written in a debate. */
export interface DebateTurn<Persona> {
  author: Persona;
  /** Whose thread this one answers; null when it opens its own, or answers whatever there is. */
  opponent: Persona | null;
  purpose: "thread" | "reply";
}

/**
 * Every persona's thread, each followed by the replies to it. Without a debate,
 * and for somebody whose opponent does not take part, the reply goes wherever
 * the forum has something to answer.
 */
export function planTurns<Persona extends { slug: string }>(
  personas: readonly Persona[],
  { isDebate }: { isDebate: boolean },
): DebateTurn<Persona>[] {
  const opponentOf = ({ slug }: Persona) =>
    (isDebate && personas.find((other) => other.slug === DEBATE_OPPONENTS[slug])) || null;
  return personas.flatMap((persona) => [
    { author: persona, opponent: null, purpose: "thread" as const },
    ...personas
      .filter((author) => (opponentOf(author) ?? author) === persona)
      .map((author) => ({
        author,
        opponent: opponentOf(author),
        purpose: "reply" as const,
      })),
  ]);
}
