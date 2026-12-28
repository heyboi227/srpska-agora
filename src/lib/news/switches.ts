import { eq } from "drizzle-orm";
import { getActiveConfig, saveConfigRevision } from "@/lib/config/service";
import type { Db } from "@/lib/db/client";
import { sources } from "@/lib/db/schema";
import { readingObstacle, type ReadingObstacle } from "./registry";

/** What the administrator decides about reading: the master switch, each source, permissions. */

export const MIN_PERMISSION_NOTE_CHARS = 20;
export const MAX_PERMISSION_NOTE_CHARS = 1000;

export async function setFeedReading(
  db: Db,
  input: { enabled: boolean; accountId: string },
): Promise<void> {
  const config = structuredClone(await getActiveConfig(db));
  if (config.news.readFeeds === input.enabled) return;
  config.news.readFeeds = input.enabled;
  await saveConfigRevision(db, {
    config,
    changeKind: "admin",
    changedByAccountId: input.accountId,
    reason: `Čitanje vesti: ${input.enabled ? "uključeno" : "isključeno"}.`,
  });
}

export type SwitchResult = { ok: true } | { ok: false; reason: ReadingObstacle | "not_found" };

/** Switching on starts with a clean slate, so the source is read at the next opportunity. */
export async function setSourceEnabled(
  db: Db,
  input: { sourceId: string; enabled: boolean; now: Date },
): Promise<SwitchResult> {
  return db.transaction(async (tx) => {
    const [source] = await tx
      .select()
      .from(sources)
      .where(eq(sources.id, input.sourceId))
      .limit(1)
      .for("update");
    if (!source) return { ok: false, reason: "not_found" };
    const obstacle = input.enabled ? readingObstacle(source) : null;
    if (obstacle) return { ok: false, reason: obstacle };
    await tx
      .update(sources)
      .set({
        isEnabled: input.enabled,
        ...(input.enabled ? { nextFetchAt: null, consecutiveFailures: 0 } : {}),
        updatedAt: input.now,
      })
      .where(eq(sources.id, source.id));
    return { ok: true };
  });
}

/**
 * Records who gave written permission. Without a note the source cannot be read,
 * so removing the note also switches the source off.
 */
export async function setPermissionNote(
  db: Db,
  input: { sourceId: string; note: string; now: Date },
): Promise<void> {
  const note = input.note.trim().slice(0, MAX_PERMISSION_NOTE_CHARS);
  await db
    .update(sources)
    .set({
      permissionNote: note,
      ...(note === "" ? { isEnabled: false } : {}),
      updatedAt: input.now,
    })
    .where(eq(sources.id, input.sourceId));
}
