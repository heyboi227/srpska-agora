import { describe, expect, it } from "vitest";
import { PERSONA_FIXTURES } from "@/fixtures/personas";
import { STANDARD_PRESET } from "@/lib/config/presets";
import { briefPersona, readConvictions, speakerOf, voiceOf } from "@/lib/context/persona";
import { runPublicationGate } from "@/lib/gates/publication-gate";
import { MockGenerationProvider } from "@/lib/providers/mock/generator";
import { MockValidationProvider } from "@/lib/providers/mock/validator";
import { dialectWords } from "@/lib/serbian/dialect";
import { cyrillicToLatin } from "@/lib/serbian/transliterate";

const now = new Date("2026-12-28T09:00:00Z");
const [slavica, jelena, goran] = ["slavica", "jelena-citateljka", "goran-bec"].map((slug) => ({
  ...PERSONA_FIXTURES.find((persona) => persona.slug === slug)!,
  id: slug,
}));

it.each(PERSONA_FIXTURES)(
  "$slug knows whether it speaks as a woman or as a man",
  ({ vocabularyNotes }) => {
    expect(cyrillicToLatin(vocabularyNotes)).toMatch(/O sebi piše u (?:žensk|mušk)om rodu\.$/);
  },
);

it("every persona has a dialect, and only Goran iz Beča writes Ijekavian", () => {
  const voices = PERSONA_FIXTURES.map((persona) => ({ persona, ...voiceOf(persona) }));
  expect(voices.filter(({ dialect }) => dialect === null)).toEqual([]);
  const ijekavian = voices.filter(({ dialect }) => dialect === "ijekavian");
  expect(ijekavian.map(({ persona }) => persona.slug)).toEqual(["goran-bec"]);
  for (const { persona, script, author } of voices) {
    expect([script, author]).toEqual([persona.scriptPreference, persona.displayName]);
  }
});

it("the mock writer has no word that only one of the dialects knows", async () => {
  const intents = [
    "introduce_topic",
    "ask_question",
    "answer_question",
    "add_context",
    "disagree",
    "alternative_interpretation",
    "correct_earlier",
  ] as const;
  const found = new Set<string>();
  for (const intent of intents) {
    for (let draft = 0; draft < 30; draft += 1) {
      const { title = "", body } = await new MockGenerationProvider().generate({
        purpose: "thread",
        persona: briefPersona(goran!, { takesSides: true }),
        intent,
        context: { community: { slug: "politika", name: "Politika", description: "" } },
        now: now.toISOString(),
        seed: `${intent} ${draft}`,
        maxOutputTokens: 1000,
        maxBodyCharacters: 1500,
      });
      const { ekavian, ijekavian } = dialectWords(`${title}\n${body}`);
      for (const word of [...ekavian, ...ijekavian]) found.add(word);
    }
  }
  expect([...found]).toEqual([]);
});

describe("political convictions", () => {
  it.each(PERSONA_FIXTURES)(
    "$slug has some, and takes them to political debates",
    async (persona) => {
      const { politics, scriptPreference, memberships } = persona;
      const { label, thesis } = readConvictions(politics);
      expect(label).not.toBe("");
      expect(thesis).toMatch(/[.!?]$/);
      expect(memberships.map(({ communitySlug }) => communitySlug)).toContain("politika");
      const report = await runPublicationGate(
        {
          kind: "persona_profile",
          body: politics,
          context: { communitySlug: "-", communityName: "-", inheritsTopic: true },
          seed: persona.slug,
        },
        { config: STANDARD_PRESET, validator: new MockValidationProvider(), now },
      );
      expect(report).toMatchObject({ outcome: "pass", script: scriptPreference });
    },
  );

  it("say who the persona is and what it stands for", () => {
    expect(readConvictions("Zelena levica: prevoz je za sve. Protiv je rudnika.")).toEqual({
      label: "Zelena levica",
      thesis: "prevoz je za sve.",
    });
    expect(readConvictions("Državu vode institucije. Sve ostalo: šala.")).toEqual({
      label: "",
      thesis: "Državu vode institucije.",
    });
    expect(readConvictions("")).toEqual({ label: "", thesis: "" });
  });

  it("reach the writer only while the personas take sides", () => {
    const withSide = briefPersona(slavica!, { takesSides: true });
    expect(withSide.politics).toBe(slavica!.politics);
    expect(briefPersona(slavica!, { takesSides: false })).not.toHaveProperty("politics");
    expect(
      briefPersona({ ...slavica!, politics: "" }, { takesSides: true }),
    ).not.toHaveProperty("politics");
    // What only the forum needs to know stays out of the request.
    expect(withSide).not.toHaveProperty("limits");
  });

  it("tell the others in a thread where an author stands, while it has a side", () => {
    const author = "Slavica iz Zrenjanina";
    expect(speakerOf(slavica!, { takesSides: true })).toEqual({
      author,
      side: "Autonomaškinja",
    });
    expect(speakerOf(slavica!, { takesSides: false })).toEqual({ author });
    expect(speakerOf({ ...slavica!, politics: "" }, { takesSides: true })).toEqual({ author });
  });

  it("show in the drafts of the mock writer, in debates about politics", async () => {
    const draftOf = async (persona: typeof slavica, slug: string, takesSides = true) => {
      const { body } = await new MockGenerationProvider().generate({
        purpose: "reply",
        persona: briefPersona(persona!, { takesSides }),
        intent: "disagree",
        context: { community: { slug, name: "Zajednica", description: "O svemu." } },
        now: now.toISOString(),
        seed: "side",
        maxOutputTokens: 1000,
        maxBodyCharacters: 1500,
      });
      return body;
    };
    expect(await draftOf(slavica, "politika")).toContain("Moj stav je poznat: Vojvodina treba");
    expect(await draftOf(jelena, "politika")).toContain("Мој став је познат: Србији је место");
    expect(await draftOf(slavica, "politika", false)).not.toContain("Moj stav je poznat");
    expect(await draftOf(slavica, "kuhinja")).not.toContain("Moj stav je poznat");
  });
});
