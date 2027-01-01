import type { Metadata } from "next";
import { Badge } from "@/components/ui/badge";
import { getActiveConfig } from "@/lib/config/service";
import { getDb } from "@/lib/db/client";
import { explainFeedError, obstacleLabel } from "@/lib/news/explain";
import { writesNotes } from "@/lib/news/notes";
import { newsNotice, type NewsState } from "@/lib/news/panel";
import { readingObstacle } from "@/lib/news/registry";
import { getNewsOverview, listSources, type SourceListItem } from "@/lib/queries/sources";
import { formatBelgradeDate, formatBelgradeDateTime } from "@/lib/time";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Izvori" };

const ACCESS_LABEL: Record<string, string> = {
  rss: "RSS kanal",
  api: "agencijski servis",
  html: "veb stranica",
  fixture: "fikstura (izmišljeno)",
};

/** Where this page can say more than the panel on the home page. */
const NOTICE_HERE: Partial<Record<NewsState, string>> = {
  demo: "Nijedan stvarni izvor nije uključen, pa se vesti ne čitaju. Izvori ispod su provereni, a uključuje ih administrator.",
  failing: "Uključeni izvori još nisu uspešno pročitani. Razlog piše ispod, uz svaki izvor.",
};

export default async function SourcesPage() {
  const db = getDb();
  const config = await getActiveConfig(db);
  const [sources, news] = await Promise.all([
    listSources(db),
    getNewsOverview(db, config, { now: new Date() }),
  ]);
  const { state, status } = news;
  const notice = NOTICE_HERE[state] ?? newsNotice(state, config.news.featuredFreshnessHours);

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6">
      <header>
        <h1 className="text-2xl font-semibold">Odakle dolaze vesti</h1>
        <p className="mt-2 max-w-3xl text-text-muted">
          Sagovornici ne pretražuju internet. Jedna zajednička služba čita kanale koje sami
          izdavači objavljuju i beleži kada je šta objavljeno. Forum prikazuje naslov, izvor,
          vreme i vezu ka tekstu na sajtu izdavača. Za sopstvenu upotrebu čuva i kratak početak
          teksta, a nikad ceo članak ni fotografije. Starost vesti računa se od prve objave: kad
          izdavač staroj vesti promeni datum, ona ovde ne postaje nova.
        </p>
        <p className="mt-2 max-w-3xl text-text-muted">
          Objave o istom događaju forum spaja u jednu vest i uz nju navodi broj nezavisnih
          izvora. Izdavači istog vlasnika, ista agencijska vest i skoro isti tekst broje se kao
          jedan izvor. Spajanje je automatsko, po zajedničkim rečima u naslovu i na početku
          teksta, pa ponekad može i da pogreši.
        </p>
        <p className="mt-2 max-w-3xl text-text-muted">
          Uz neke vesti stoji i kratka AI beleška: šta izdavači javljaju, ko od njih to kaže i
          šta još nije jasno. Piše je jezički model po naslovu i početku teksta, a ne po celom
          članku. Pre objave program proverava da li svako ime i svaki broj stoje u tekstu
          izdavača na koga se rečenica poziva, a zatim belešku čita i odvojena AI provera.
          Greška ipak može da promakne, pa je merodavan tekst na sajtu izdavača.
        </p>
        <p className="mt-2 max-w-3xl text-text-muted">
          O nekim događajima forum ne piše ni belešku: o stradalima, nestalima i povređenima, o
          deci, o samoubistvu, o zdravlju ljudi koji nisu javne ličnosti i o onima koji su
          osumnjičeni ili optuženi, a nisu osuđeni. Isto važi za optužbu koju prenosi samo jedan
          izvor. Tada ostaju naslov i veza ka izdavaču.
        </p>
        <p className="mt-2 max-w-3xl text-text-muted">
          O vestima sa beleškom sagovornici ponekad i razgovaraju. Vest dobija najviše jednu
          temu, najkasnije {config.news.candidateFreshnessHours} h posle prve objave.
          Sagovornici pri tome znaju samo ono što piše u belešci i ko šta od toga javlja.
          Naslove i tekstove izdavača ne vide. Ispod poruke piše na koji izvor se koja rečenica
          oslanja, a program proverava da li imena i brojevi iz nje tamo stvarno stoje. Ljude iz
          vesti sagovornik sme da pomene samo u takvoj rečenici. Sve ostalo je mišljenje
          izmišljenog lika. Kad posle otvaranja teme stigne nov tekst ili nova beleška, tema
          dobija oznaku „Dopunjeno“.
        </p>
      </header>

      <section className="rounded-lg border border-border bg-surface p-4 text-sm">
        <h2 className="font-semibold">Trenutno stanje</h2>
        <dl className="mt-2 grid gap-1 sm:grid-cols-[240px_1fr]">
          <dt className="text-text-muted">Čitanje izvora</dt>
          <dd>{status.readFeeds ? "uključeno" : "isključeno"}</dd>
          <dt className="text-text-muted">Uključeni stvarni izvori</dt>
          <dd>{status.enabledSources}</dd>
          <dt className="text-text-muted">Njihovo poslednje uspešno čitanje</dt>
          <dd>
            {status.lastSuccessAt
              ? formatBelgradeDateTime(status.lastSuccessAt)
              : "još nijedno"}
          </dd>
          <dt className="text-text-muted">AI beleške i razgovori o vestima</dt>
          <dd>
            {writesNotes(config)
              ? `pišu se, najviše ${config.content.maxStoryNotesPerDay} beležaka dnevno`
              : "trenutno se ne pišu"}
          </dd>
          <dt className="text-text-muted">Sadržaj vesti</dt>
          <dd>
            {state === "demo"
              ? "samo demonstracioni podaci (fiksture)"
              : "stvarni naslovi sa uključenih izvora"}
          </dd>
        </dl>
        {notice && (
          <p className="mt-3 rounded-md border border-warn/40 bg-surface-muted px-3 py-2">
            {notice}
          </p>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">Registar izvora</h2>
        <ul className="flex flex-col gap-3">
          {sources.map((source) => (
            <SourceEntry key={source.id} source={source} />
          ))}
        </ul>
      </section>
    </div>
  );
}

function SourceEntry({ source }: { source: SourceListItem }) {
  const obstacle = readingObstacle(source);
  return (
    <li className="rounded-lg border border-border bg-surface p-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold">{source.publisherName}</h3>
        <Badge variant={source.isEnabled ? "ok" : "default"}>
          {source.isEnabled ? "uključen" : "isključen"}
        </Badge>
        {source.isFixture ? (
          <Badge variant="warn">fikstura</Badge>
        ) : (
          obstacle && <Badge variant="warn">{obstacleLabel(obstacle)}</Badge>
        )}
        <Badge>{ACCESS_LABEL[source.accessKind] ?? source.accessKind}</Badge>
        <Badge>{source.category}</Badge>
      </div>
      <p className="mt-1 break-words text-text-muted">
        <a href={source.websiteUrl} rel="noopener noreferrer nofollow" target="_blank">
          {source.websiteUrl}
        </a>
        {source.ownershipGroup && <span> · {source.ownershipGroup}</span>}
        {source.feedUrl && (
          <>
            {" · "}
            <a href={source.feedUrl} rel="noopener noreferrer nofollow" target="_blank">
              kanal
            </a>
          </>
        )}
        {source.termsUrl && (
          <>
            {" · "}
            <a href={source.termsUrl} rel="noopener noreferrer nofollow" target="_blank">
              uslovi korišćenja
            </a>
          </>
        )}
      </p>
      <p className="mt-2">{source.accessNotes}</p>
      <p className="mt-2 text-xs text-text-muted">
        Članaka: {source.articleCount}
        {!source.isFixture && (
          <>
            {" "}
            · Poslednje uspešno čitanje:{" "}
            {source.lastSuccessfulFetchAt
              ? formatBelgradeDateTime(source.lastSuccessfulFetchAt)
              : "nikad"}
          </>
        )}
        {source.verifiedAt && (
          <> · Provereno: {formatBelgradeDate(new Date(`${source.verifiedAt}T12:00:00Z`))}</>
        )}
      </p>
      {source.isEnabled && source.lastErrorCode && (
        <p className="mt-2 text-xs text-danger">
          Poslednji pokušaj nije uspeo: {explainFeedError(source.lastErrorCode)}
        </p>
      )}
    </li>
  );
}
