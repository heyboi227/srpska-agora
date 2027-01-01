import type { ContentScript, PersonaBrief, Speaker } from "@/lib/providers/types";
import { expectedDialect, type Dialect } from "@/lib/serbian/dialect";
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

/** How an author writes, whatever it answers. */
export interface Voice {
  script: ContentScript;
  /** Null when nothing says which. */
  dialect: Dialect | null;
}

export const voiceOf = ({
  scriptPreference,
  vocabularyNotes,
}: Pick<PersonaBrief, "scriptPreference" | "vocabularyNotes">): Voice => ({
  script: scriptPreference,
  dialect: expectedDialect(vocabularyNotes),
});

/** An author as the others in a thread know it, with its side only while the personas have one. */
export const speakerOf = (
  { displayName, politics }: { displayName: string; politics: string },
  { takesSides }: { takesSides: boolean },
): Speaker => ({
  author: displayName,
  ...(takesSides && politics ? { side: readConvictions(politics).label } : {}),
});

/** Convictions begin with who the persona is and what it stands for: "Suverenista: Kosovo je...". */
export function readConvictions(politics: string): { label: string; thesis: string } {
  const [first = ""] = splitSentences(politics);
  const [, label = "", thesis = first] = /^([^:]+): (.+)$/su.exec(first) ?? [];
  return { label, thesis };
}
