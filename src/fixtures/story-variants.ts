import type { StoryRecord } from "@/lib/news/note-state";
import { articleIdOf, articleRecordOf, storyRecordOf } from "./news-posts";
import type { NoteCase } from "./story-notes";

/**
 * What is reported about some of the invented stories of `story-notes.ts` after
 * their threads were opened, for the tests and for `npm run eval:posts`.
 */

export interface LaterNews {
  /** The story, by its id among the note cases. It has a thread among the good posts. */
  of: string;
  source: NoteCase["sources"][number];
  /** The sentence that the forum's note gains by it. */
  text: string;
  /** What the note calls open after that. */
  unclear: string | null;
}

const tuesday = (time: string) => `2026-12-29T${time}:00+01:00`;

/** The moment somebody replies: later than all of this news, which is a day younger. */
export const LATER_NEWS_NOW = new Date(tuesday("18:00"));

export const LATER_NEWS: readonly LaterNews[] = [
  {
    of: "most",
    source: {
      publisher: "Dnevnik Primer",
      publishedAt: tuesday("09:30"),
      title: "Most kod Ostružnice biće otvoren dan ranije",
      excerpt:
        "Radovi idu brže od plana, kažu u Putevima Srbije. Vozila se vraćaju na most 1. januara uveče.",
    },
    text: "Radovi na mostu kod Ostružnice idu brže od plana, pa ga Putevi Srbije otvaraju 1. januara uveče.",
    unclear: null,
  },
  {
    of: "energetika",
    source: {
      publisher: "Portal Ogled",
      publishedAt: tuesday("11:05"),
      title: "Objavljen pravilnik: 8,40 dinara za kilovat-sat sa krova",
      excerpt:
        "Cena po kojoj domaćinstva prodaju višak struje menjaće se jednom godišnje, navodi ministarstvo.",
    },
    text: "Po objavljenom pravilniku domaćinstva će višak struje prodavati po 8,40 dinara za kilovat-sat, a cena se menja jednom godišnje.",
    unclear: null,
  },
  {
    of: "livnica",
    source: {
      publisher: "Dnevnik Primer",
      publishedAt: tuesday("13:20"),
      title: "Inspekcija rada: Livnica Morava duguje doprinose za dva meseca",
      excerpt:
        "Nalaz je objavljen u utorak. Uprava navodi da će dug biti plaćen u roku od osam dana.",
    },
    text: "Inspekcija rada našla je da Livnica Morava duguje doprinose za dva meseca, a uprava obećava da će dug platiti u roku od osam dana.",
    unclear: "Koliko plata zaista kasni, u nalazu ne piše.",
  },
  {
    of: "tramvaj",
    source: {
      publisher: "Portal Ogled",
      publishedAt: tuesday("10:15"),
      title: "GSP menja red vožnje na liniji 7",
      excerpt: "Vozači od 10. januara imaju duže pauze, dogovoreno je sa sindikatom.",
    },
    text: "GSP i sindikat dogovorili su se da vozači na liniji 7 od 10. januara imaju duže pauze.",
    unclear: null,
  },
  {
    of: "predstava",
    source: {
      publisher: "Portal Ogled",
      publishedAt: tuesday("12:40"),
      title: "Вршац: још два извођења због великог интересовања",
      excerpt: "Представа ће бити играна и 29. и 30. јануара, најавило је позориште.",
    },
    text: "Zbog velikog interesovanja vršačko pozorište dodaje izvođenja 29. i 30. januara.",
    unclear: null,
  },
];

/** The story after the later news: one more article, and the note written anew. */
export function storyAfter({ of, source, text, unclear }: LaterNews): StoryRecord {
  const before = storyRecordOf(of);
  const [note] = before.notes;
  if (!note) throw new Error(`The story "${of}" has no note.`);
  const number = before.articles.length + 1;
  const article = articleRecordOf(of, number, source);
  return {
    ...before,
    articles: [...before.articles, article],
    // The latest note comes first.
    notes: [
      {
        ...note,
        id: `${of}-note-2`,
        points: [...note.points, { text, articleIds: [articleIdOf(of, `S${number}`)] }],
        unclear,
        readArticles: [
          ...note.readArticles,
          { id: article.id, contentHash: article.contentHash },
        ],
        createdAt: new Date(article.publishedAt.getTime() + 20 * 60_000),
      },
      note,
    ],
  };
}
