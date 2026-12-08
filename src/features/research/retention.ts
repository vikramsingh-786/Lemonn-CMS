import { db } from "@/lib/db";

const DAY_MS = 24 * 3_600_000;

/**
 * Provider calls kept this long: the usage card counts 30 days and the Tavily budget this calendar
 * month, and a call's saved result is only reused within its own run.
 */
export const OPERATION_KEEP_DAYS = 40;
/** Runs older than this drop their off-topic list (shown only when an editor asks, while fresh). */
export const OFF_TOPIC_KEEP_DAYS = 30;

/**
 * Frees database space that nothing needs any more, so the free plan's storage lasts: old provider
 * call records, and old runs' off-topic lists. Runs, stories, drafts, articles, images and evidence
 * passages stay (the article checks still read the passages when an old article is edited).
 * Called when the schedule starts a run (a few times a weekday), never per tick.
 */
export async function pruneOldData(
  now = Date.now(),
): Promise<{ operations: number; offTopic: number }> {
  const { count: operations } = await db().operationResult.deleteMany({
    where: { createdAt: { lt: new Date(now - OPERATION_KEEP_DAYS * DAY_MS) } },
  });
  // pg_column_size reads the stored size without loading the value: an emptied list is skipped.
  const offTopic = await db().$executeRaw`
    UPDATE "ResearchRun" SET "offTopic" = '[]'::jsonb
    WHERE "createdAt" < ${new Date(now - OFF_TOPIC_KEEP_DAYS * DAY_MS)}
      AND pg_column_size("offTopic") > 16`;
  return { operations, offTopic };
}
