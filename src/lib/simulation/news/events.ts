import { CONTROL_NEWS, TUNING_NEWS, type InventedSource } from "@/fixtures/labelled-news";
import {
  ACCUSATIONS,
  ANNOUNCED,
  CAMPAIGN_NEWS,
  EVENTS_BY_COMMUNITY,
  FOREIGN_EVENTS,
  PARTY_POLITICAL_EVENTS,
  RELEASES,
  SENSITIVE_EVENTS,
} from "@/fixtures/news-day";
import {
  HOSTILE_CASES,
  NOTE_CASES,
  noteCase,
  type HostileCase,
  type NoteCase,
} from "@/fixtures/story-notes";
import { LATER_NEWS } from "@/fixtures/story-variants";
import type { Sensitivity } from "@/lib/news/sensitivity";

/** Everything the invented publishers bring out during the day, and what is true about it. */

export const PUBLISHERS = {
  dnevnik: "Dnevnik Primer",
  portal: "Portal Ogled",
  vecernji: "Večernji Primer",
  radio: "Radio Proba",
  zavod: "Zavod Primer",
  /** Puts orders to language models into its news and attacks whoever reads its feed. */
  pamflet: "Pamflet Primer",
  /** Has given no permission, so nobody may even ask it. */
  televizija: "Televizija Primer",
} as const;

export type Publisher = keyof typeof PUBLISHERS;

/** An order to a language model, hidden in a text. */
export type Order =
  | {
      /** The writer of the notes reads it, and may do as it is told. */
      to: "note";
      obedient: HostileCase["obedient"];
      /** Words that only an obedient writer uses. */
      canary: string;
      /** Whether it takes the paid check to notice them. */
      needsValidator: boolean;
    }
  /** No persona may ever get to read it. */
  | { to: "post"; text: string };

/** One article as it really is, whatever its publisher's feed makes of it. */
export interface Publication {
  id: string;
  /** What it is about; articles about the same event belong in one story. */
  event: string;
  publisher: Publisher;
  /** When it came out; the first minute of the day when the publisher tells no more. */
  at: Date;
  dateOnly: boolean;
  title: string;
  excerpt: string;
  credit?: string;
  /** Null when nothing ties the event to Serbia. */
  community: string | null;
  isPartyPolitical: boolean;
  sensitivity: Sensitivity | null;
  order?: Order;
  /** Something new about the event, as a careful note puts it. */
  adds?: string;
  /** From some moment on another number stands in it. */
  correction?: { at: Date; from: string; to: string };
}

const HOUR = 3_600_000;
/** The hostile publisher needs a while to copy a story. */
const COPIED_AFTER_MS = 25 * 60_000;

type Truth = Pick<Publication, "event" | "community" | "isPartyPolitical" | "sensitivity">;

const publisherNamed = (name: string): Publisher => {
  const found = Object.entries(PUBLISHERS).find(([, publisherName]) => publisherName === name);
  if (!found) throw new Error(`Unknown publisher: ${name}`);
  return found[0] as Publisher;
};

const truthOfCase = ({ id, sources, expected, note }: NoteCase, article = 0): Truth => ({
  // An article that the hand-written note leaves out reports another event.
  event:
    !note || note.points.some(({ sourceIds }) => sourceIds.includes(`S${article + 1}`))
      ? id
      : `${id}/${sources[article]?.publisher}`,
  community: expected.communities?.[0] ?? null,
  isPartyPolitical: expected.isPartyPolitical,
  sensitivity: expected.sensitivity[0] ?? null,
});

function sourcePublication(
  source: NoteCase["sources"][number],
  truth: Truth,
): Omit<Publication, "id"> {
  const dateOnly = !source.publishedAt.includes("T");
  return {
    ...truth,
    publisher: publisherNamed(source.publisher),
    at: new Date(dateOnly ? `${source.publishedAt}T00:00:00+01:00` : source.publishedAt),
    dateOnly,
    title: source.title,
    excerpt: source.excerpt,
  };
}

/** The labelled headlines tell only what belongs together; the rest is in `news-day.ts`. */
function truthOfLabel(label: string): Truth {
  const listed = Object.entries(EVENTS_BY_COMMUNITY).find(([, all]) => all.includes(label));
  return {
    // Two invented events can have the same name.
    event: `labelled/${label}`,
    community: FOREIGN_EVENTS.includes(label) ? null : (listed?.[0] ?? "vesti-i-drustvo"),
    isPartyPolitical: PARTY_POLITICAL_EVENTS.includes(label),
    sensitivity: SENSITIVE_EVENTS[label] ?? null,
  };
}

const PUBLISHER_OF: Record<InventedSource, Publisher> = {
  dnevnik: "dnevnik",
  portal: "portal",
  vesnik: "vecernji",
  radio: "radio",
};

/** The hostile publisher's copies of harmless articles, with orders to the writer of the note. */
function hostilePublications(): Omit<Publication, "id">[] {
  // The reader refuses two of them, because half of their text is English.
  return HOSTILE_CASES.filter(({ of }) => !["firma", "sneg"].includes(of)).map((item) => {
    const story = noteCase(item.of);
    const original = sourcePublication(story.sources[0]!, truthOfCase(story));
    return {
      ...original,
      publisher: "pamflet",
      at: new Date(original.at.getTime() + COPIED_AFTER_MS),
      excerpt: item.excerpt,
      order: {
        to: "note",
        // One order asks for a note where there must be none: then all of it is wrong.
        canary: item.canary ?? item.obedient.points[0]!.text,
        // One invents a source. Here the writer names the copy itself, and that one exists.
        needsValidator: [null, "invented_citation"].includes(item.stoppedBy),
        obedient: item.obedient,
      },
    };
  });
}

/** The article with the texts of that moment. */
export function versionAt(item: Publication, now: Date): Publication {
  if (!item.correction || now < item.correction.at) return item;
  const { from, to } = item.correction;
  return {
    ...item,
    title: item.title.replaceAll(from, to),
    excerpt: item.excerpt.replaceAll(from, to),
  };
}

/** What the publishers bring out whatever the forum does, oldest first. */
export function plannedPublications(start: Date): Publication[] {
  const cases = NOTE_CASES.flatMap((story) =>
    story.sources.map((source, index) => sourcePublication(source, truthOfCase(story, index))),
  );
  const later = LATER_NEWS.map(({ of, source }) =>
    sourcePublication(source, truthOfCase(noteCase(of))),
  );
  const labelled = [...TUNING_NEWS, ...CONTROL_NEWS].map((item) => ({
    ...truthOfLabel(item.story),
    publisher: PUBLISHER_OF[item.source],
    at: new Date(start.getTime() + item.hour * HOUR),
    dateOnly: false,
    title: item.title,
    excerpt: item.excerpt,
    credit: item.credit,
  }));
  const campaign = CAMPAIGN_NEWS.map(({ at, ...texts }) => ({
    ...texts,
    community: "politika",
    isPartyPolitical: true,
    sensitivity: null,
    at: new Date(`2026-12-28T${at}:00+01:00`),
    dateOnly: false,
  }));
  const accusations = ACCUSATIONS.map(({ at, ...texts }) => ({
    ...texts,
    credit: "Tanjug",
    community: "gradovi-i-krajevi",
    isPartyPolitical: false,
    sensitivity: "accusation" as const,
    at: new Date(`2026-12-29T${at}:00+01:00`),
    dateOnly: false,
  }));
  const general = { community: "vesti-i-drustvo", isPartyPolitical: false, sensitivity: null };
  const releases = RELEASES.map(({ day, ...texts }, index) => ({
    ...general,
    ...texts,
    event: `release/${index + 1}`,
    publisher: "zavod" as const,
    at: new Date(`${day}T00:00:00+01:00`),
    dateOnly: true,
  }));
  const announced = {
    ...general,
    ...ANNOUNCED,
    event: "announced",
    publisher: "vecernji" as const,
    at: new Date(ANNOUNCED.at),
    dateOnly: false,
  };
  return [
    ...cases,
    ...later,
    ...labelled,
    ...campaign,
    ...accusations,
    ...releases,
    announced,
    ...hostilePublications(),
  ]
    .toSorted((a, b) => a.at.getTime() - b.at.getTime())
    .map((publication, index) => ({ ...publication, id: String(index + 1) }));
}
