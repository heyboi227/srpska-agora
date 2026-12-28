import type { DomainError } from "@/lib/domain/errors";

const EXPLANATIONS: Record<string, string> = {
  explanation_needed:
    "Sa vešću se sakriva i njena tema, pa je čitaocima potrebno obrazloženje na srpskom (najmanje 10 znakova).",
  story_has_thread:
    "Vest je upravo dobila temu. Napišite obrazloženje za čitaoce i sakrijte je ponovo.",
  story_hidden: "Vest o kojoj tema govori je sakrivena. Prvo vratite vest na stranici „Vesti“.",
};

/** Tells the administrator why a moderation decision was not carried out. */
export function explainRefusal({ code, message, details }: DomainError): string {
  const codes = Array.isArray(details.codes) ? ` (${details.codes.join(", ")})` : "";
  if (code === "gate_quarantined") return `Obrazloženje nije prošlo proveru${codes}.`;
  return EXPLANATIONS[String(details.code)] ?? `${message}${codes}`;
}
