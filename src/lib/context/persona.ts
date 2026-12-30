import type { PersonaBrief } from "@/lib/providers/types";
import { splitSentences } from "@/lib/serbian/sentences";

/**
 * What a writer gets to know about its persona, from the database or from the
 * fixtures: its convictions only while the personas take sides in politics.
 */
export function briefPersona(
  persona: Required<PersonaBrief>,
  { takesSides }: { takesSides: boolean },
): PersonaBrief {
  const { id, slug, displayName, style, scriptPreference, vocabularyNotes, interests } =
    persona;
  return {
    id,
    slug,
    displayName,
    style,
    scriptPreference,
    vocabularyNotes,
    interests,
    ...(takesSides && persona.politics ? { politics: persona.politics } : {}),
  };
}

/** Convictions begin with who the persona is and what it stands for: "Suverenista: Kosovo je...". */
export function readConvictions(politics: string): { label: string; thesis: string } {
  const [first = ""] = splitSentences(politics);
  const [, label = "", thesis = first] = /^([^:]+): (.+)$/su.exec(first) ?? [];
  return { label, thesis };
}
