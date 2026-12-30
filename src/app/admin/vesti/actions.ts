"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/lib/db/client";
import { setNoteRemoved, setStoryHidden } from "@/lib/news/stories";
import { requireAdmin } from "@/server/auth";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** Hides a story from the public pages or brings it back. */
export async function setStoryHiddenAction(formData: FormData): Promise<void> {
  const session = await requireAdmin();
  const storyId = String(formData.get("storyId"));
  if (!UUID.test(storyId)) return;
  await setStoryHidden(getDb(), {
    storyId,
    hidden: formData.get("hidden") === "true",
    accountId: session.account.id,
    now: new Date(),
  });
  revalidatePath("/admin/vesti");
  revalidatePath("/");
}

/** Takes the forum's note off a story or puts it back. */
export async function setNoteRemovedAction(formData: FormData): Promise<void> {
  const session = await requireAdmin();
  const storyId = String(formData.get("storyId"));
  if (!UUID.test(storyId)) return;
  await setNoteRemoved(getDb(), {
    storyId,
    removed: formData.get("removed") === "true",
    accountId: session.account.id,
    now: new Date(),
  });
  revalidatePath("/admin/vesti");
  revalidatePath("/");
}
