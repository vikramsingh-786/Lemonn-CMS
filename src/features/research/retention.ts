import { Prisma } from "@/generated/prisma/client";
import { hasOpenWork } from "@/features/articles/list-view";
import { db } from "@/lib/db";
import { ACTIVE_MS, FINISHED_STAGES } from "./run-store";

const DAY_MS = 24 * 3_600_000;
const IST_MS = 5.5 * 3_600_000;

/** Old runs are cleaned up every this many days (counted in IST calendar days). */
export const CLEANUP_EVERY_DAYS = 3;
/**
 * Provider-call records kept this long after their run is gone: the usage card counts 30 days
 * and the Tavily budget this calendar month.
 */
export const OPERATION_KEEP_DAYS = 40;
/**
 * A run whose articles editors are still working on (in editing, or approved and not yet in
 * WordPress as they are now) is kept this long, so nobody loses an approved article to cleanup.
 */
export const OPEN_WORK_KEEP_DAYS = 14;
/** The WorkerTick row that records the last cleanup (the "tick" row is the trigger's heartbeat). */
const CLEANUP_ROW = "cleanup";

/** The IST calendar day of `ms`, as "2026-12-13". */
export function istDay(ms: number): string {
  return new Date(ms + IST_MS).toISOString().slice(0, 10);
}

/** Midnight IST at the start of `day` ("2026-12-13"). */
function istMidnight(day: string): Date {
  return new Date(`${day}T00:00:00+05:30`);
}

/** Whole IST days from `from` to `to` (13 Dec → 16 Dec = 3). */
function daysBetween(from: string, to: string): number {
  return Math.round((istMidnight(to).getTime() - istMidnight(from).getTime()) / DAY_MS);
}

/** True when the last cleanup was CLEANUP_EVERY_DAYS or more IST days ago (or never ran). */
export function cleanupDueAfter(lastCleanup: Date | null, now: number): boolean {
  if (!lastCleanup) return true;
  return daysBetween(istDay(lastCleanup.getTime()), istDay(now)) >= CLEANUP_EVERY_DAYS;
}

/**
 * Deletes old research runs, every CLEANUP_EVERY_DAYS days, on the first tick of the day it is due.
 * Kept: today's runs and the runs of the most recent earlier day that had any (normally yesterday;
 * on a Monday, Friday). Everything before that day is deleted, with its articles, banner images
 * and history (cascade); posts already sent to WordPress stay in WordPress. A run still going is
 * never deleted, and neither is a run with open work (an article in editing, or approved and not
 * yet in WordPress as it is now) for up to OPEN_WORK_KEEP_DAYS days. Provider-call records stay (their run link becomes null) so usage counts and the
 * Tavily monthly budget stay right; their saved results are emptied, and records older than
 * OPERATION_KEEP_DAYS are deleted.
 *
 * Example: runs on 9, 10, 11 and 12 Dec, cleanup on 13 Dec → 9, 10 and 11 Dec are deleted, 12 Dec
 * is kept; the next cleanup is on 16 Dec.
 */
export async function cleanupOldRuns(
  now = Date.now(),
): Promise<{ ran: boolean; runs: number; keptFrom: string | null; operations: number }> {
  const last = await db().workerTick.findUnique({ where: { id: CLEANUP_ROW } });
  if (!cleanupDueAfter(last?.at ?? null, now))
    return { ran: false, runs: 0, keptFrom: null, operations: 0 };

  const today = istMidnight(istDay(now));
  const latestEarlier = await db().researchRun.findFirst({
    where: { createdAt: { lt: today } },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  let runs = 0;
  let keptFrom: string | null = null;
  if (latestEarlier) {
    keptFrom = istDay(latestEarlier.createdAt.getTime());
    const old = {
      createdAt: { lt: istMidnight(keptFrom) },
      // Never a run that is still going: finished, or no step and no save for ACTIVE_MS.
      OR: [
        { stage: { in: FINISHED_STAGES } },
        {
          updatedAt: { lt: new Date(now - ACTIVE_MS) },
          OR: [{ stepLockUntil: null }, { stepLockUntil: { lt: new Date(now) } }],
        },
      ],
    };
    const candidates = await db().researchRun.findMany({
      where: old,
      select: { id: true, createdAt: true },
    });
    const keep = await runsWithOpenWork(
      candidates
        .filter((r) => r.createdAt.getTime() >= now - OPEN_WORK_KEEP_DAYS * DAY_MS)
        .map((r) => r.id),
    );
    const ids = candidates.map((r) => r.id).filter((id) => !keep.has(id));
    if (ids.length > 0) {
      await db().operationResult.updateMany({
        where: { runId: { in: ids } },
        data: { result: Prisma.DbNull },
      });
      ({ count: runs } = await db().researchRun.deleteMany({ where: { id: { in: ids } } }));
    }
  }
  const { count: operations } = await db().operationResult.deleteMany({
    where: { createdAt: { lt: new Date(now - OPERATION_KEEP_DAYS * DAY_MS) } },
  });
  await db().workerTick.upsert({
    where: { id: CLEANUP_ROW },
    create: { id: CLEANUP_ROW, at: new Date(now) },
    update: { at: new Date(now) },
  });
  return { ran: true, runs, keptFrom, operations };
}

/** Of `runIds`, the runs that have an article with open work (see hasOpenWork). */
async function runsWithOpenWork(runIds: string[]): Promise<Set<string>> {
  if (runIds.length === 0) return new Set();
  const articles = await db().article.findMany({
    where: { runId: { in: runIds }, status: { in: ["draft", "ready"] } },
    select: {
      runId: true,
      status: true,
      version: true,
      wpPostId: true,
      image: { select: { wpMediaId: true } },
      events: {
        where: { kind: "sent" },
        orderBy: { at: "desc" },
        take: 1,
        select: { version: true },
      },
    },
  });
  return new Set(
    articles
      .filter(({ events, ...a }) =>
        hasOpenWork({ ...a, lastSentVersion: events[0]?.version ?? null }),
      )
      .map((a) => a.runId),
  );
}
