import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { PublishedTime } from "@/components/published-time";
import { StoryNote } from "@/components/story-note";
import { Button } from "@/components/ui/button";
import { getActiveConfig } from "@/lib/config/service";
import { getDb } from "@/lib/db/client";
import { describeCoverage, explainMissingNote } from "@/lib/news/explain";
import { writesNotes } from "@/lib/news/notes";
import { newsNotice } from "@/lib/news/panel";
import { listActiveCommunities } from "@/lib/queries/communities";
import { getNewsOverview } from "@/lib/queries/sources";
import {
  listStories,
  storyAnchor,
  type NewsStory,
  type StoryArticle,
} from "@/lib/queries/stories";
import { formatBelgradeDateTime } from "@/lib/time";
import { requireAdmin } from "@/server/auth";
import { setNoteRemovedAction, setStoryHiddenAction } from "./actions";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Vesti", robots: { index: false } };

const HOUR_MS = 3_600_000;
/** How many stories after the ones in the panel are worth a look. */
const NEXT_STORIES = 30;

export default async function AdminStoriesPage() {
  await requireAdmin();
  const db = getDb();
  const config = await getActiveConfig(db);
  const now = new Date();
  const { maxFeaturedStories, featuredFreshnessHours, candidateFreshnessHours } = config.news;
  const [news, hidden, communities] = await Promise.all([
    getNewsOverview(db, config, { now, limit: maxFeaturedStories + NEXT_STORIES }),
    listStories(db, {
      since: new Date(now.getTime() - candidateFreshnessHours * HOUR_MS),
      hidden: true,
    }),
    listActiveCommunities(db),
  ]);
  const communityNames = new Map(communities.map(({ id, name }) => [id, name]));
  const shown = news.stories.slice(0, maxFeaturedStories);
  const next = news.stories.slice(maxFeaturedStories);
  const notice = newsNotice(news.state, featuredFreshnessHours);

  return (
    <div className="flex flex-col gap-6">
      <header>
        <h1 className="text-2xl font-semibold">Vesti</h1>
        <p className="mt-1 max-w-3xl text-sm text-text-muted">
          Objave o istom događaju forum sam spaja u jednu vest, po rečima koje su im zajedničke.
          Vest koja je pogrešno spojena ili ne treba da bude na početnoj strani ovde možete da
          sakrijete. Sa njom ostaju sakrivene i objave koje joj se kasnije pridruže. Šta se
          čita, određuje se na stranici <Link href="/admin/izvori">Izvori</Link>.
        </p>
        <p className="mt-2 max-w-3xl text-sm text-text-muted">
          {writesNotes(config)
            ? `Uz vesti forum piše kratke AI beleške, najviše ${config.content.maxStoryNotesPerDay} dnevno, a ostale vesti čekaju na red. Belešku koja ne valja ovde možete da uklonite; za tu vest se nova onda ne piše.`
            : "Beleške uz vesti se trenutno ne pišu: za njih forum mora da radi uživo i da čita vesti."}
        </p>
        {notice && (
          <p
            role="status"
            className="mt-3 max-w-3xl rounded-md border border-warn/50 px-3 py-2 text-sm"
          >
            {notice}
          </p>
        )}
      </header>

      <Section
        id="na-pocetnoj"
        title="Na početnoj strani"
        note={`Najviše ${maxFeaturedStories}, ne starije od ${featuredFreshnessHours} h. Napred idu vesti koje prenosi više nezavisnih izvora, novije vesti i vesti sa beleškom, a svaka sledeća vest istog izdavača ide malo niže.`}
        empty="Na početnoj strani trenutno nema stvarnih vesti."
        stories={shown}
        communityNames={communityNames}
        now={now}
      />
      <Section
        id="sledece"
        title="Sledeće po redu"
        note={
          next.length > 0
            ? `Prikazano ${next.length} od ${news.freshStories - shown.length}.`
            : undefined
        }
        empty="Nema drugih vesti iz ovog perioda."
        stories={next}
        communityNames={communityNames}
        now={now}
      />
      <Section
        id="sakrivene"
        title="Sakrivene"
        note={`Vesti iz poslednja ${candidateFreshnessHours} h.`}
        empty="Nijedna vest nije sakrivena."
        stories={hidden}
        communityNames={communityNames}
        now={now}
      />
    </div>
  );
}

function Section({
  id,
  title,
  note,
  empty,
  stories,
  communityNames,
  now,
}: {
  id: string;
  title: string;
  note?: string;
  empty: string;
  stories: NewsStory[];
  communityNames: ReadonlyMap<string, string>;
  now: Date;
}) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2">
      <h2 id={id} className="text-lg font-semibold">
        {title}
      </h2>
      {note && <p className="max-w-3xl text-xs text-text-muted">{note}</p>}
      {stories.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-text-muted">
          {empty}
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {stories.map((story) => (
            <StoryEntry
              key={story.id}
              story={story}
              communityNames={communityNames}
              now={now}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function StoryEntry({
  story,
  communityNames,
  now,
}: {
  story: NewsStory;
  communityNames: ReadonlyMap<string, string>;
  now: Date;
}) {
  const isHidden = story.hiddenAt !== null;
  return (
    <li
      id={storyAnchor(story.id)}
      className="flex scroll-mt-4 flex-col gap-2 rounded-lg border border-border bg-surface p-4 text-sm sm:flex-row sm:items-start sm:justify-between"
    >
      <div className="min-w-0 flex-1">
        <p className="font-medium">
          <ArticleLink article={story.lead} />
        </p>
        <Meta article={story.lead} now={now}>
          {" · "}
          {describeCoverage(story)}
          {story.hiddenAt && <> · sakriveno {formatBelgradeDateTime(story.hiddenAt)}</>}
        </Meta>
        {story.others.length > 0 && (
          <ul className="mt-2 flex flex-col gap-2 border-l-2 border-border pl-3">
            {story.others.map((article) => (
              <li key={article.id}>
                <ArticleLink article={article} />
                <Meta article={article} now={now} />
              </li>
            ))}
          </ul>
        )}
        <NoteEntry story={story} communityNames={communityNames} now={now} />
      </div>
      <form action={setStoryHiddenAction} className="shrink-0">
        <input type="hidden" name="storyId" value={story.id} />
        <input type="hidden" name="hidden" value={String(!isHidden)} />
        <Button type="submit" size="sm" variant={isHidden ? "secondary" : "danger"}>
          {isHidden ? "Vrati" : "Sakrij"}
          <span className="sr-only"> vest: {story.lead.title}</span>
        </Button>
      </form>
    </li>
  );
}

/** The note as readers see it, or why there is none, and the switch for it. */
function NoteEntry({
  story,
  communityNames,
  now,
}: {
  story: NewsStory;
  communityNames: ReadonlyMap<string, string>;
  now: Date;
}) {
  const { note, noteState: state } = story;
  if (state.kind === "missing") return null;
  return (
    <div className="mt-3 flex max-w-3xl flex-col items-start gap-2">
      {note && <StoryNote note={note} now={now} />}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-text-muted">
        <p>
          {state.kind === "shown" ? (
            <>
              Zajednica: {communityNames.get(state.note.communityId ?? "") ?? "nijedna"}
              {state.note.isPartyPolitical && " · partijska politika"}
            </>
          ) : (
            explainMissingNote(state)
          )}
          {state.kind === "rejected" && (
            <>
              {" "}
              Razlozi: {state.codes.join(", ")}. <Link href="/admin/karantin">Karantin</Link>
            </>
          )}
        </p>
        {(state.kind === "shown" || state.kind === "removed") && (
          <form action={setNoteRemovedAction}>
            <input type="hidden" name="storyId" value={story.id} />
            <input type="hidden" name="removed" value={String(state.kind === "shown")} />
            <Button type="submit" size="sm" variant="secondary">
              {state.kind === "shown" ? "Ukloni belešku" : "Vrati belešku"}
              <span className="sr-only"> za vest: {story.lead.title}</span>
            </Button>
          </form>
        )}
      </div>
    </div>
  );
}

function ArticleLink({ article }: { article: StoryArticle }) {
  return (
    <a
      href={article.canonicalUrl}
      rel="noopener noreferrer nofollow"
      target="_blank"
      className="break-words"
    >
      {article.title}
    </a>
  );
}

function Meta({
  article,
  now,
  children,
}: {
  article: StoryArticle;
  now: Date;
  children?: ReactNode;
}) {
  return (
    <p className="text-xs text-text-muted">
      <span className="font-medium text-text">{article.publisher}</span>
      {article.originCredit && ` (potpis: ${article.originCredit})`}
      {" · "}
      <PublishedTime article={article} now={now} />
      {children}
    </p>
  );
}
