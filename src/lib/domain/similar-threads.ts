import { and, desc, eq, gte } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { threads } from "@/lib/db/schema";
import { isSameTopic, type TopicText } from "@/lib/serbian/similarity";

/**
 * A topic may come back once its thread has been quiet for this long. The window
 * also bounds chance matches, which grow with the number of threads compared.
 */
export const SIMILAR_THREAD_WINDOW_DAYS = 14;
const MAX_REPORTED = 3;

export interface SimilarThread {
  id: string;
  title: string;
}

/** Published threads of any community, active lately, that already cover the draft's topic. */
export async function findSimilarThreads(
  db: DbOrTx,
  draft: TopicText,
  now: Date,
): Promise<SimilarThread[]> {
  const since = new Date(now.getTime() - SIMILAR_THREAD_WINDOW_DAYS * 24 * 3_600_000);
  const rows = await db
    .select({ id: threads.id, title: threads.title, body: threads.body })
    .from(threads)
    .where(and(eq(threads.status, "published"), gte(threads.lastActivityAt, since)))
    .orderBy(desc(threads.lastActivityAt), desc(threads.id));
  return rows
    .filter((row) => isSameTopic(draft, row))
    .slice(0, MAX_REPORTED)
    .map(({ id, title }) => ({ id, title }));
}
