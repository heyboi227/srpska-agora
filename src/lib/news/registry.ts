import { isDeepStrictEqual } from "node:util";
import { and, eq, notInArray } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { sources, type FetchPolicy } from "@/lib/db/schema";

/**
 * The reviewed list of publishers. Everything here was checked by reading the
 * publisher's own pages on the day in `verifiedAt`; a change is a code change
 * that somebody reviews. The database holds a copy next to what belongs to the
 * administrator (the switch, the permission note) and to the reader (its state).
 */

export type SourceRow = typeof sources.$inferSelect;

export interface RegisteredSource {
  slug: string;
  publisherName: string;
  websiteUrl: string;
  /** null when the publisher offers no feed the forum could read. */
  feedUrl: string | null;
  accessKind: "rss" | "api" | "html";
  /** See `sourceAccessStatusEnum`. */
  accessStatus: "cleared" | "permission_needed" | "unavailable";
  category: string;
  language: "sr";
  /** Publishers in one group do not confirm each other's stories. */
  ownershipGroup: string | null;
  termsUrl: string | null;
  verifiedAt: string;
  /** Shown on /izvori. */
  accessNotes: string;
  fetchPolicy: FetchPolicy;
}

const HALF_HOURLY: FetchPolicy = {
  intervalMinutes: 30,
  maxItemsPerFetch: 50,
  storeExcerptsOnly: true,
};

export const SOURCE_REGISTRY: readonly RegisteredSource[] = [
  {
    slug: "021",
    publisherName: "021.rs",
    websiteUrl: "https://www.021.rs/",
    feedUrl: "https://www.021.rs/rss/all",
    accessKind: "rss",
    accessStatus: "cleared",
    category: "vesti",
    language: "sr",
    ownershipGroup: "Radio-difuzno preduzeće 021, Novi Sad",
    termsUrl: "https://www.021.rs/menu/index/60",
    verifiedAt: "2026-12-27",
    accessNotes:
      "Kanal i uslovi su provereni. Dozvoljeno je prenošenje najviše 600 znakova od početka teksta, uz navođenje izvora ispod naslova i vezu ka celom tekstu; fotografije traže posebnu saglasnost. Forum prikazuje samo naslov, izvor, vreme i vezu.",
    fetchPolicy: {
      ...HALF_HOURLY,
      leaveOut: {
        paths: [
          "/info/misljenja-i-intervjui/",
          "/zivot/",
          "/zabava/poznati/",
          "/zabava/zanimljivosti/",
        ],
        titles: ["Dnevni kviz", "Osmosmerka"],
      },
    },
  },
  {
    slug: "danas",
    publisherName: "Danas",
    websiteUrl: "https://www.danas.rs/",
    feedUrl: "https://www.danas.rs/feed/",
    accessKind: "rss",
    accessStatus: "cleared",
    category: "vesti",
    language: "sr",
    ownershipGroup: "Adria News Network",
    termsUrl: null,
    verifiedAt: "2026-12-27",
    accessNotes:
      "Kanal je proveren. Posebni uslovi prenošenja nisu pronađeni na sajtu, pa važi opšte autorsko pravo: forum prikazuje samo naslov, izvor, vreme i vezu. Danas i N1 pripadaju istoj medijskoj grupi, čija je prodaja u decembru 2026. bila predmet postupka pred Komisijom za zaštitu konkurencije.",
    fetchPolicy: {
      ...HALF_HOURLY,
      leaveOut: { paths: ["/dijalog/", "/kolumna/", "/podkast/", "/zivot/"] },
    },
  },
  {
    slug: "rzs",
    publisherName: "Republički zavod za statistiku",
    websiteUrl: "https://www.stat.gov.rs/",
    feedUrl: "https://www.stat.gov.rs/rss",
    accessKind: "rss",
    accessStatus: "cleared",
    category: "statistika",
    language: "sr",
    ownershipGroup: "državna institucija",
    termsUrl: "https://www.stat.gov.rs/en-us/copyright/",
    verifiedAt: "2026-12-27",
    accessNotes:
      "Zvanična statistička saopštenja. Korišćenje je dozvoljeno uz navođenje izvora. Kanal ne navodi dan objave, pa se dan čita iz veze ka saopštenju. Saopštenje potvrđuje da je institucija nešto objavila; tumačenja traže dodatni kontekst.",
    fetchPolicy: { ...HALF_HOURLY, intervalMinutes: 60, dateSource: "link" },
  },
  {
    slug: "rts",
    publisherName: "RTS",
    websiteUrl: "https://www.rts.rs/",
    feedUrl: "https://www.rts.rs/vesti/rss.html",
    accessKind: "rss",
    accessStatus: "permission_needed",
    category: "vesti",
    language: "sr",
    ownershipGroup: "javni medijski servis",
    termsUrl: "https://www.rts.rs/pravila-upotrebe-sadrzaja.html",
    verifiedAt: "2026-12-27",
    accessNotes:
      "Kanal radi, ali pravila sajta traže pisanu saglasnost za korišćenje sadržaja. Dok saglasnosti nema, forum ovaj kanal ne čita.",
    fetchPolicy: HALF_HOURLY,
  },
  {
    slug: "n1",
    publisherName: "N1",
    websiteUrl: "https://n1info.rs/",
    feedUrl: "https://n1info.rs/feed/",
    accessKind: "rss",
    accessStatus: "permission_needed",
    category: "vesti",
    language: "sr",
    ownershipGroup: "Adria News Network",
    termsUrl: "https://n1info.rs/pravila-koriscenja/",
    verifiedAt: "2026-12-27",
    accessNotes:
      "Kanal radi, ali pravila sajta traže pisanu saglasnost za korišćenje sadržaja. Dok saglasnosti nema, forum ovaj kanal ne čita. N1 i Danas pripadaju istoj medijskoj grupi.",
    fetchPolicy: HALF_HOURLY,
  },
  {
    slug: "beta",
    publisherName: "Beta",
    websiteUrl: "https://beta.rs/",
    feedUrl: null,
    accessKind: "api",
    accessStatus: "unavailable",
    category: "agencija",
    language: "sr",
    ownershipGroup: null,
    termsUrl: null,
    verifiedAt: "2026-12-27",
    accessNotes:
      "Novinska agencija koja sadržaj prodaje pretplatnicima, pa ga forum ne čita. Kada više medija prenese isti izveštaj agencije, to se računa kao jedno poreklo.",
    fetchPolicy: HALF_HOURLY,
  },
  {
    slug: "serbia-travel",
    publisherName: "Turistička organizacija Srbije",
    websiteUrl: "https://www.serbia.travel/",
    feedUrl: null,
    accessKind: "html",
    accessStatus: "unavailable",
    category: "kultura-i-turizam",
    language: "sr",
    ownershipGroup: "državna institucija",
    termsUrl: null,
    verifiedAt: "2026-12-27",
    accessNotes:
      "Objavljuje turistički materijal (jela, mesta, običaje), a ne vesti, pa ga forum ne čita kao izvor vesti. Takav materijal nije dokaz o spornim pitanjima.",
    fetchPolicy: HALF_HOURLY,
  },
];

/**
 * Other outlets of the owners above. The forum does not read them, but publishers
 * credit them. Checked on 2026-12-28 in the announcement of Adria News Network:
 * https://n1info.rs/vesti/adria-news-network-n1-nova-radar-danas-vijesti-forbes-srbija/
 */
export const OTHER_OUTLETS: readonly { name: string; ownershipGroup: string }[] = [
  { name: "Nova", ownershipGroup: "Adria News Network" },
  { name: "Nova.rs", ownershipGroup: "Adria News Network" },
  { name: "Nova S", ownershipGroup: "Adria News Network" },
  { name: "Radar", ownershipGroup: "Adria News Network" },
];

export type ReadingObstacle = "fixture" | "no_feed" | "unavailable" | "permission_needed";

/** Why a source may not be read at all, or null when the administrator may switch it on. */
export function readingObstacle(
  source: Pick<
    SourceRow,
    "isFixture" | "feedUrl" | "accessKind" | "accessStatus" | "permissionNote"
  >,
): ReadingObstacle | null {
  if (source.isFixture) return "fixture";
  if (source.accessStatus === "unavailable") return "unavailable";
  if (!source.feedUrl || source.accessKind !== "rss") return "no_feed";
  if (source.accessStatus === "permission_needed" && source.permissionNote.trim() === "") {
    return "permission_needed";
  }
  return null;
}

/** Reading state that is only true for one feed address. */
const FRESH_STATE = {
  nextFetchAt: null,
  consecutiveFailures: 0,
  lastErrorCode: null,
  lastError: null,
  feedEtag: null,
  feedLastModified: null,
  robotsCheckedAt: null,
  robotsAllowed: null,
} satisfies Partial<SourceRow>;

export interface RegistrySync {
  added: number;
  updated: number;
  switchedOff: number;
}

/**
 * Brings the database copy in line with the reviewed list. It never switches a
 * source on and never touches the permission note. It switches a source off
 * when the list no longer allows reading it, or no longer names it.
 */
export async function syncSourceRegistry(
  db: DbOrTx,
  now: Date,
  registry: readonly RegisteredSource[] = SOURCE_REGISTRY,
): Promise<RegistrySync> {
  const result: RegistrySync = { added: 0, updated: 0, switchedOff: 0 };
  await db.transaction(async (tx) => {
    for (const { slug, ...facts } of registry) {
      const inserted = await tx
        .insert(sources)
        .values({ slug, ...facts, isEnabled: false, createdAt: now, updatedAt: now })
        .onConflictDoNothing({ target: sources.slug })
        .returning({ id: sources.id });
      if (inserted.length > 0) {
        result.added += 1;
        continue;
      }
      const [row] = await tx
        .select()
        .from(sources)
        .where(eq(sources.slug, slug))
        .limit(1)
        .for("update");
      if (!row) continue;
      const switchOff = row.isEnabled && readingObstacle({ ...row, ...facts }) !== null;
      const changed = !matches(row, facts);
      if (!changed && !switchOff) continue;
      await tx
        .update(sources)
        .set({
          ...facts,
          ...(row.feedUrl === facts.feedUrl ? {} : FRESH_STATE),
          ...(switchOff ? { isEnabled: false } : {}),
          updatedAt: now,
        })
        .where(eq(sources.id, row.id));
      if (changed) result.updated += 1;
      if (switchOff) result.switchedOff += 1;
    }
    const dropped = await tx
      .update(sources)
      .set({ isEnabled: false, updatedAt: now })
      .where(
        and(
          eq(sources.isEnabled, true),
          eq(sources.isFixture, false),
          notInArray(
            sources.slug,
            registry.map((entry) => entry.slug),
          ),
        ),
      )
      .returning({ id: sources.id });
    result.switchedOff += dropped.length;
  });
  return result;
}

function matches(row: SourceRow, facts: Omit<RegisteredSource, "slug">): boolean {
  const keys = Object.keys(facts) as (keyof typeof facts)[];
  // PostgreSQL returns jsonb keys in its own order, which this comparison ignores.
  return keys.every((key) => isDeepStrictEqual(row[key], facts[key]));
}
