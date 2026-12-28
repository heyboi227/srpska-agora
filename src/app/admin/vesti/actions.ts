"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/db/client";
import { createServiceContext } from "@/lib/domain/context";
import { isDomainError } from "@/lib/domain/errors";
import { moderateStory } from "@/lib/domain/moderation";
import { setNoteRemoved } from "@/lib/news/stories";
import { isUuid } from "@/lib/uuid";
import { requireAdmin } from "@/server/auth";
import type { ModerationState } from "../actions";
import { explainRefusal } from "../refusals";

/** Hides a story from the public pages, with its thread if it has one, or brings the story back. */
export async function moderateStoryAction(
  _previous: ModerationState,
  formData: FormData,
): Promise<ModerationState> {
  const session = await requireAdmin();
  const storyId = String(formData.get("storyId"));
  const action = String(formData.get("action"));
  const explanation = String(formData.get("explanation") ?? "");
  if (!isUuid(storyId) || (action !== "hide" && action !== "restore")) {
    return { error: "Nepoznata moderatorska akcija." };
  }
  const ctx = await createServiceContext({ origin: "admin" });
  try {
    const threadId = await moderateStory(
      {
        actor: { kind: "admin", accountId: session.account.id },
        storyId,
        action,
        explanation,
      },
      ctx,
    );
    if (threadId) revalidatePath(`/t/${threadId}`);
  } catch (error) {
    if (!isDomainError(error)) throw error;
    // The story may have got a thread since the page was loaded.
    revalidatePath("/admin/vesti");
    return { error: explainRefusal(error), explanation };
  }
  revalidatePath("/admin/vesti");
  revalidatePath("/admin/sadrzaj");
  revalidatePath("/");
  return { ok: true };
}

/** Takes the forum's note off a story or puts it back. */
export async function setNoteRemovedAction(formData: FormData): Promise<void> {
  const session = await requireAdmin();
  const storyId = String(formData.get("storyId"));
  if (!isUuid(storyId)) return;
  await setNoteRemoved(getDb(), {
    storyId,
    removed: formData.get("removed") === "true",
    accountId: session.account.id,
    now: new Date(),
  });
  revalidatePath("/admin/vesti");
  revalidatePath("/");
}
