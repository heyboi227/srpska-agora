"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/db/client";
import { sources } from "@/lib/db/schema";
import { getEnv } from "@/lib/env";
import { describeReasons, explainFeedError, obstacleLabel } from "@/lib/news/explain";
import { inspectFeed } from "@/lib/news/reader";
import { readingObstacle } from "@/lib/news/registry";
import {
  MIN_PERMISSION_NOTE_CHARS,
  setFeedReading,
  setPermissionNote,
  setSourceEnabled,
} from "@/lib/news/switches";
import { formatBelgradeDate, formatBelgradeDateTime } from "@/lib/time";
import { requireAdmin } from "@/server/auth";

/** Actions of the sources page. As everywhere in the admin area, each one checks the session. */

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function sourceIdOf(formData: FormData): string | null {
  const id = String(formData.get("sourceId"));
  return UUID.test(id) ? id : null;
}

function refreshNews(): void {
  for (const path of ["/admin/izvori", "/admin", "/admin/konfiguracija", "/izvori", "/"]) {
    revalidatePath(path);
  }
}

export async function setFeedReadingAction(formData: FormData): Promise<void> {
  const session = await requireAdmin();
  await setFeedReading(getDb(), {
    enabled: formData.get("enabled") === "true",
    accountId: session.account.id,
  });
  refreshNews();
}

export async function setSourceEnabledAction(formData: FormData): Promise<void> {
  await requireAdmin();
  const sourceId = sourceIdOf(formData);
  if (!sourceId) return;
  // The page offers no button for a source that may not be read; a stale page
  // that asks anyway changes nothing and is redrawn with the current state.
  await setSourceEnabled(getDb(), {
    sourceId,
    enabled: formData.get("enabled") === "true",
    now: new Date(),
  });
  refreshNews();
}

export interface PermissionState {
  error?: string;
  saved?: boolean;
}

export async function savePermissionAction(
  _previous: PermissionState,
  formData: FormData,
): Promise<PermissionState> {
  await requireAdmin();
  const sourceId = sourceIdOf(formData);
  if (!sourceId) return { error: "Nepoznat izvor." };
  const remove = formData.get("intent") === "remove";
  const note = remove ? "" : String(formData.get("note") ?? "").trim();
  if (!remove && note.length < MIN_PERMISSION_NOTE_CHARS) {
    return {
      error: `Upišite ko je dao saglasnost, kada i gde je sačuvana (najmanje ${MIN_PERMISSION_NOTE_CHARS} znakova).`,
    };
  }
  await setPermissionNote(getDb(), { sourceId, note, now: new Date() });
  refreshNews();
  return { saved: true };
}

export interface FeedTestState {
  checkedAt?: string;
  error?: { explanation: string; detail?: string };
  facts?: { label: string; value: string }[];
  samples?: { title: string; url: string; published: string }[];
}

/** Reads a feed once for the administrator. Nothing is stored. */
export async function testFeedAction(
  _previous: FeedTestState,
  formData: FormData,
): Promise<FeedTestState> {
  await requireAdmin();
  const sourceId = sourceIdOf(formData);
  if (!sourceId) return { error: { explanation: "Nepoznat izvor." } };
  const [source] = await getDb()
    .select()
    .from(sources)
    .where(eq(sources.id, sourceId))
    .limit(1);
  if (!source) return { error: { explanation: "Nepoznat izvor." } };
  const obstacle = readingObstacle(source);
  if (obstacle) {
    return { error: { explanation: `Ovaj izvor se ne čita: ${obstacleLabel(obstacle)}.` } };
  }

  const now = new Date();
  const checkedAt = formatBelgradeDateTime(now);
  const result = await inspectFeed(source, {
    now,
    userAgent: getEnv().AGORA_FEED_USER_AGENT,
  });
  if (!result.ok) {
    return {
      checkedAt,
      error: {
        explanation: explainFeedError(result.code),
        detail: `${result.code}: ${result.detail}`,
      },
    };
  }
  const when = (date: Date, dateOnly: boolean) =>
    dateOnly ? formatBelgradeDate(date) : formatBelgradeDateTime(date);
  return {
    checkedAt,
    facts: [
      {
        label: "Stavki u kanalu",
        value: `${result.seen}, upotrebljivih ${result.usable}`,
      },
      { label: "Izostavljeno", value: describeReasons(result.reasons) || "ništa" },
      { label: "robots.txt", value: result.robotsRule ?? "nema pravila za ovaj kanal" },
      {
        label: "Zapis",
        value: `${result.format === "atom" ? "Atom" : "RSS"}, ${Math.ceil(result.bytes / 1024)} KB, grešaka u zapisu: ${result.xmlErrors}`,
      },
      { label: "Trajanje", value: `${result.durationMs} ms` },
    ],
    samples: result.samples.map((sample) => ({
      title: sample.title,
      url: sample.url,
      published: when(sample.publishedAt, sample.dateOnly),
    })),
  };
}
