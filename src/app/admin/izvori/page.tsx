import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { FeedTest, PermissionForm } from "@/components/admin/source-controls";
import { TableScroll, TD, TH, TR } from "@/components/admin/table-scroll";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { getActiveConfig } from "@/lib/config/service";
import { getDb } from "@/lib/db/client";
import { getEnv } from "@/lib/env";
import { describeReasons, explainFeedError, obstacleLabel } from "@/lib/news/explain";
import { readingObstacle } from "@/lib/news/registry";
import { listWorkerHeartbeats } from "@/lib/queries/admin";
import {
  getReadingStatus,
  listFeedReads,
  listSources,
  type SourceListItem,
} from "@/lib/queries/sources";
import { formatBelgradeDate, formatBelgradeDateTime } from "@/lib/time";
import { requireAdmin } from "@/server/auth";
import { setFeedReadingAction, setSourceEnabledAction } from "./actions";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Izvori vesti", robots: { index: false } };

const OUTCOME: Record<string, { label: string; variant: "ok" | "default" | "danger" }> = {
  read: { label: "pročitano", variant: "ok" },
  unchanged: { label: "bez promena", variant: "default" },
  failed: { label: "neuspešno", variant: "danger" },
};

const ACCESS_ORDER: SourceListItem["accessStatus"][] = [
  "cleared",
  "permission_needed",
  "unavailable",
];

export default async function AdminSourcesPage() {
  await requireAdmin();
  const db = getDb();
  const config = await getActiveConfig(db);
  const [sources, status, reads, heartbeats] = await Promise.all([
    listSources(db),
    getReadingStatus(db, config),
    listFeedReads(db, 40),
    listWorkerHeartbeats(db),
  ]);
  const { readFeeds, rssPollMinutes, featuredFreshnessHours, retentionDays } = config.news;
  const workerActive = heartbeats.some((heartbeat) => !heartbeat.stale);
  // A fixed order: switching a source on must not move its card under the pointer.
  const publishers = sources
    .filter((source) => !source.isFixture)
    .sort(
      (a, b) =>
        ACCESS_ORDER.indexOf(a.accessStatus) - ACCESS_ORDER.indexOf(b.accessStatus) ||
        a.publisherName.localeCompare(b.publisherName, "sr"),
    );

  return (
    <div className="flex flex-col gap-4">
      <header>
        <h1 className="text-2xl font-semibold">Izvori vesti</h1>
        <p className="mt-1 max-w-3xl text-sm text-text-muted">
          Forum čita samo kanale sa ovog spiska. Podaci o izdavačima su provereni ručno i
          menjaju se u kodu; ovde se odlučuje šta se čita. Javna verzija spiska je na stranici{" "}
          <Link href="/izvori">Odakle dolaze vesti</Link>.
        </p>
      </header>

      <Card>
        <CardHeader>
          <CardTitle>Čitanje vesti</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={readFeeds ? "ok" : "default"}>
              {readFeeds ? "čitanje uključeno" : "čitanje isključeno"}
            </Badge>
            <Badge>uključenih izvora: {status.enabledSources}</Badge>
            {status.failingSources > 0 && (
              <Badge variant="danger">izvora sa greškom: {status.failingSources}</Badge>
            )}
            <form action={setFeedReadingAction}>
              <input type="hidden" name="enabled" value={String(!readFeeds)} />
              <Button type="submit" size="sm" variant={readFeeds ? "danger" : "default"}>
                {readFeeds ? "Isključi čitanje vesti" : "Uključi čitanje vesti"}
              </Button>
            </form>
          </div>
          {readFeeds && !workerActive && (
            <p role="status" className="rounded-md border border-warn/50 px-3 py-2">
              Radnik nije aktivan, pa se kanali trenutno ne čitaju. Pokrenite ga komandom{" "}
              <code>npm run dev:worker</code>.
            </p>
          )}
          {readFeeds && status.enabledSources === 0 && (
            <p role="status" className="rounded-md border border-warn/50 px-3 py-2">
              Nijedan izvor nije uključen. Uključite bar jedan izvor ispod.
            </p>
          )}
          <p className="max-w-3xl text-text-muted">
            Radnik svakih 5 minuta proverava koji je izvor na redu, a isti izvor čita najviše
            jednom u {rssPollMinutes} minuta. Čitanje ne troši budžet i ne zavisi od režima ni
            od pauze akcija. Kad se čitanje isključi, već pročitani naslovi ostaju u panelu dok
            ne zastare ({featuredFreshnessHours} h); kad se isključi pojedini izvor, njegovi
            naslovi odmah nestaju. Forum se izdavačima predstavlja kao{" "}
            <code>{getEnv().AGORA_FEED_USER_AGENT}</code>.
          </p>
        </CardContent>
      </Card>

      <section aria-labelledby="izdavaci" className="flex flex-col gap-3">
        <h2 id="izdavaci" className="text-lg font-semibold">
          Izdavači
        </h2>
        {publishers.map((source) => (
          <SourceCard key={source.id} source={source} readFeeds={readFeeds} />
        ))}
      </section>

      <section aria-labelledby="citanja" className="flex flex-col gap-2">
        <h2 id="citanja" className="text-lg font-semibold">
          Poslednja čitanja
        </h2>
        {reads.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border px-4 py-6 text-center text-sm text-text-muted">
            Još nijedan kanal nije pročitan.
          </p>
        ) : (
          <TableScroll label="Poslednja čitanja">
            <table className="w-full min-w-[56rem] text-sm">
              <thead>
                <tr>
                  <th className={TH}>Vreme</th>
                  <th className={TH}>Izvor</th>
                  <th className={TH}>Ishod</th>
                  <th className={TH}>U kanalu</th>
                  <th className={TH}>Novo</th>
                  <th className={TH}>Izmenjeno</th>
                  <th className={TH}>Izostavljeno</th>
                  <th className={TH}>Najnovija stavka</th>
                  <th className={TH}>Trajanje</th>
                </tr>
              </thead>
              <tbody>
                {reads.map((read) => (
                  <tr key={read.id} className={TR}>
                    <td className={`${TD} whitespace-nowrap`}>
                      {formatBelgradeDateTime(read.startedAt)}
                    </td>
                    <td className={TD}>{read.publisher}</td>
                    <td className={TD}>
                      <Badge variant={OUTCOME[read.outcome]?.variant}>
                        {OUTCOME[read.outcome]?.label ?? read.outcome}
                      </Badge>
                      {read.errorCode && (
                        <p className="mt-1 max-w-72 text-xs text-text-muted">
                          {explainFeedError(read.errorCode)}
                        </p>
                      )}
                    </td>
                    <td className={TD}>{read.outcome === "read" ? read.itemsSeen : "—"}</td>
                    <td className={TD}>{read.outcome === "read" ? read.itemsNew : "—"}</td>
                    <td className={TD}>{read.outcome === "read" ? read.itemsChanged : "—"}</td>
                    <td className={`${TD} max-w-72 text-xs`}>
                      {describeReasons(read.reasons) || "—"}
                    </td>
                    <td className={`${TD} whitespace-nowrap`}>
                      {read.newestItemAt ? formatBelgradeDateTime(read.newestItemAt) : "—"}
                    </td>
                    <td className={`${TD} whitespace-nowrap`}>{read.durationMs} ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        )}
        <p className="text-xs text-text-muted">
          Zapisi o čitanju i članci na koje se forum nigde ne poziva brišu se posle{" "}
          {retentionDays} dana.
        </p>
      </section>
    </div>
  );
}

function SourceCard({ source, readFeeds }: { source: SourceListItem; readFeeds: boolean }) {
  const obstacle = readingObstacle(source);
  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle>{source.publisherName}</CardTitle>
          <Badge variant={source.isEnabled ? "ok" : "default"}>
            {source.isEnabled ? "uključen" : "isključen"}
          </Badge>
          {obstacle && <Badge variant="warn">{obstacleLabel(obstacle)}</Badge>}
          {source.isEnabled && source.consecutiveFailures > 0 && (
            <Badge variant="danger">
              neuspešnih čitanja zaredom: {source.consecutiveFailures}
            </Badge>
          )}
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm">
        <p className="max-w-3xl">{source.accessNotes}</p>
        <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[200px_1fr]">
          <Fact label="Kanal">
            {source.feedUrl ? <External href={source.feedUrl} /> : "nema"}
          </Fact>
          <Fact label="Uslovi korišćenja">
            {source.termsUrl ? <External href={source.termsUrl} /> : "nisu pronađeni"}
            {source.verifiedAt &&
              `, provereno ${formatBelgradeDate(new Date(`${source.verifiedAt}T12:00:00Z`))}`}
          </Fact>
          {source.ownershipGroup && (
            <Fact label="Izdavač ili grupa">{source.ownershipGroup}</Fact>
          )}
          {source.feedUrl && !obstacle && (
            <>
              <Fact label="Poslednje uspešno čitanje">
                {source.lastSuccessfulFetchAt
                  ? formatBelgradeDateTime(source.lastSuccessfulFetchAt)
                  : "nikad"}
              </Fact>
              <Fact label="Sledeće čitanje">{nextRead(source, readFeeds)}</Fact>
              <Fact label="robots.txt">{robots(source)}</Fact>
              <Fact label="Sačuvanih članaka">{source.articleCount}</Fact>
            </>
          )}
          {source.lastErrorCode && (
            <Fact label="Poslednja greška">
              {explainFeedError(source.lastErrorCode)}
              <span className="block font-mono text-xs break-words text-text-muted">
                {source.lastErrorCode}: {source.lastError}
              </span>
            </Fact>
          )}
        </dl>
        {source.accessStatus === "permission_needed" && (
          <PermissionForm sourceId={source.id} note={source.permissionNote} />
        )}
        {(source.isEnabled || !obstacle) && (
          <div className="flex flex-wrap items-start gap-2">
            <form action={setSourceEnabledAction}>
              <input type="hidden" name="sourceId" value={source.id} />
              <input type="hidden" name="enabled" value={String(!source.isEnabled)} />
              <Button type="submit" size="sm" variant={source.isEnabled ? "danger" : "default"}>
                {source.isEnabled ? "Isključi izvor" : "Uključi izvor"}
                <span className="sr-only"> {source.publisherName}</span>
              </Button>
            </form>
            {!obstacle && <FeedTest sourceId={source.id} publisher={source.publisherName} />}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="contents">
      <dt className="text-text-muted">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

function External({ href }: { href: string }) {
  return (
    <a href={href} rel="noopener noreferrer nofollow" target="_blank">
      {href}
    </a>
  );
}

function nextRead(source: SourceListItem, readFeeds: boolean): string {
  if (!source.isEnabled) return "izvor je isključen";
  if (!readFeeds) return "čitanje vesti je isključeno";
  return source.nextFetchAt
    ? formatBelgradeDateTime(source.nextFetchAt)
    : "čim radnik stigne, najkasnije za 5 minuta";
}

function robots(source: SourceListItem): string {
  if (!source.robotsCheckedAt) return "još nije provereno";
  const verdict = source.robotsAllowed ? "dozvoljava čitanje" : "ne dozvoljava čitanje";
  return `${verdict}, provereno ${formatBelgradeDateTime(source.robotsCheckedAt)}`;
}
