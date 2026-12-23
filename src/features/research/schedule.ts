import "server-only";
/**
 * Scheduled research runs (worker mode): the cron tick starts a run at each RESEARCH_SCHEDULE time
 * (IST), Monday to Friday, by itself, with the admins' default sources, at most once per slot and at most
 * RESEARCH_SCHEDULE_MAX_PER_DAY a day. A scheduled run that stalled because ticks arrived late (the
 * trigger can miss a call or time out) is resumed by the next tick, a few times at most.
 */
import { DEFAULT_SOURCES } from "@/features/dashboard/data";
import { db } from "@/lib/db";
import type { ServerEnv, WorkerEnv } from "@/lib/env";
import { newRun } from "./discovery";
import { prepareResume } from "./pipeline";
import { createRunIfIdle, getRun, saveReopenedRun, withRunLock } from "./run-store";
import { configuredSources } from "./source-settings";

const IST_MS = 5.5 * 3_600_000;
/** A slot still starts when the tick comes up to this late (the trigger can miss calls). */
const GRACE_MS = 60 * 60_000;
/** Stalled scheduled runs this recent are resumed. */
const RESUME_WITHIN_MS = 3 * 3_600_000;
const MAX_RESUMES = 3;
const WINDOW_HOURS = 24;
/** Shown as the run's starter. */
export const SCHEDULE_NAME = "Schedule";
/** How getRun describes a run stopped for lack of progress. */
const STALLED = "Stopped: no progress";

/**
 * The pure helpers' default: weekdays only. The tick passes RESEARCH_DAYS (env.ts; every day by
 * default since 23 Dec 2026). Runs can be started by hand on any day.
 */
export const WEEKDAYS: readonly number[] = [1, 2, 3, 4, 5];
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** The weekday (0 Sunday … 6 Saturday) of an IST calendar day "YYYY-MM-DD". */
const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();

/** Whether scheduled runs happen on this IST calendar day. */
export const isRunDay = (day: string, days: readonly number[] = WEEKDAYS) =>
  days.includes(weekday(day));

/** The IST calendar day of `now`, "YYYY-MM-DD". */
export function istDay(now: Date): string {
  return new Date(now.getTime() + IST_MS).toISOString().slice(0, 10);
}

/**
 * The slot due at `now`: the latest schedule time (IST "HH:MM") that has passed within GRACE_MS,
 * as "YYYY-MM-DD HH:MM" (IST day), or null. Yesterday's late slots count just after midnight.
 */
export function dueSlot(
  now: Date,
  times: readonly string[],
  days: readonly number[] = WEEKDAYS,
): string | null {
  const today = istDay(now);
  const yesterday = istDay(new Date(now.getTime() - 24 * 3_600_000));
  let best: { slot: string; at: number } | null = null;
  for (const day of [yesterday, today].filter((d) => isRunDay(d, days)))
    for (const t of times) {
      const at = Date.parse(`${day}T${t}:00+05:30`);
      if (at <= now.getTime() && now.getTime() - at < GRACE_MS && (!best || at > best.at))
        best = { slot: `${day} ${t}`, at };
    }
  return best?.slot ?? null;
}

/**
 * The next schedule time after `now` on a run day, as "HH:MM" IST plus the day ("today",
 * "tomorrow" or a weekday name, e.g. "Monday" on a Friday evening); null without a schedule.
 */
export function nextSlot(
  now: Date,
  times: readonly string[],
  days: readonly number[] = WEEKDAYS,
): { time: string; day: string } | null {
  if (times.length === 0) return null;
  const sorted = [...times].sort();
  for (let ahead = 0; ahead <= 7; ahead++) {
    const day = istDay(new Date(now.getTime() + ahead * 24 * 3_600_000));
    if (!isRunDay(day, days)) continue;
    const time = sorted.find((t) => Date.parse(`${day}T${t}:00+05:30`) > now.getTime());
    if (time)
      return {
        time,
        day: ahead === 0 ? "today" : ahead === 1 ? "tomorrow" : DAY_NAMES[weekday(day)]!,
      };
  }
  return null;
}

export type ScheduledAction = { action: "started" | "resumed"; runId: string };

/**
 * Called by the tick when no run is going: resumes a scheduled run that stalled, else starts the
 * slot that is due. Null when there is nothing to do.
 */
export async function scheduledTick(
  worker: Pick<WorkerEnv, "RESEARCH_SCHEDULE" | "RESEARCH_SCHEDULE_MAX_PER_DAY"> & {
    /** Weekdays (0 Sunday … 6 Saturday) scheduled runs happen on; default Monday to Friday. */
    RESEARCH_DAYS?: readonly number[];
  },
  env: ServerEnv,
  now = new Date(),
): Promise<ScheduledAction | null> {
  if (worker.RESEARCH_SCHEDULE.length === 0) return null;
  return (await resumeStalled(env, now)) ?? (await startDue(worker, env, now));
}

/** The latest scheduled run, if it was stopped only because ticks came too late: resumed. */
async function resumeStalled(env: ServerEnv, now: Date): Promise<ScheduledAction | null> {
  const recent = await db().scheduledRun.findFirst({
    where: { runId: { not: null }, createdAt: { gt: new Date(now.getTime() - RESUME_WITHIN_MS) } },
    orderBy: { createdAt: "desc" },
  });
  if (!recent?.runId || recent.resumes >= MAX_RESUMES) return null;
  const runId = recent.runId;
  // Records the stall first (stage "cancelled"): read while holding the lock, the run would count
  // as active (the lock is a step in progress) and never as stalled.
  const seen = await getRun(runId, { stopAbandoned: true });
  // Only a stall: a run someone stopped, or one that failed, stays as it is.
  if (seen?.stage !== "cancelled" || !seen.stageDetail.startsWith(STALLED)) return null;
  const resumed = await withRunLock(runId, async (lock) => {
    const run = await getRun(runId);
    if (!run || prepareResume(run, env, SCHEDULE_NAME)) return false;
    return (await saveReopenedRun(run, lock)) === "ok";
  });
  if (!resumed) return null;
  await db().scheduledRun.update({
    where: { slot: recent.slot },
    data: { resumes: { increment: 1 } },
  });
  return { action: "resumed", runId };
}

/** Starts the slot that is due, once, within the daily cap. */
async function startDue(
  worker: Pick<WorkerEnv, "RESEARCH_SCHEDULE" | "RESEARCH_SCHEDULE_MAX_PER_DAY"> & {
    /** Weekdays (0 Sunday … 6 Saturday) scheduled runs happen on; default Monday to Friday. */
    RESEARCH_DAYS?: readonly number[];
  },
  env: ServerEnv,
  now: Date,
): Promise<ScheduledAction | null> {
  const slot = dueSlot(now, worker.RESEARCH_SCHEDULE, worker.RESEARCH_DAYS);
  if (!slot) return null;
  if (await db().scheduledRun.findUnique({ where: { slot } })) return null;
  const today = await db().scheduledRun.count({
    where: { slot: { startsWith: slot.slice(0, 10) } },
  });
  if (today >= worker.RESEARCH_SCHEDULE_MAX_PER_DAY) {
    console.warn(`scheduled run ${slot} skipped: ${today} already started on that day`);
    return null;
  }
  // The slot is claimed first: a second tick at the same moment fails here, not after a run exists.
  try {
    await db().scheduledRun.create({ data: { slot } });
  } catch (e) {
    if ((e as { code?: string }).code === "P2002") return null;
    throw e;
  }
  const enabled = new Set(
    (await configuredSources())
      .filter((s) => s.enabled && (env.TAVILY_API_KEY || !s.paidSearch))
      .map((s) => s.id),
  );
  const sources = DEFAULT_SOURCES.filter((s) => enabled.has(s.id));
  if (sources.length === 0) {
    console.warn(`scheduled run ${slot} skipped: no sources are on`);
    return null;
  }
  const end = now;
  const start = new Date(end.getTime() - WINDOW_HOURS * 3_600_000);
  const run = newRun(
    sources,
    { start: start.toISOString(), end: end.toISOString() },
    SCHEDULE_NAME,
  );
  run.stageDetail = `Scheduled run (${slot.slice(11)} IST): ${run.stageDetail}`;
  // Someone's run is going: this slot is skipped (it stays claimed, so it isn't retried later).
  if (await createRunIfIdle(run)) return null;
  await db().scheduledRun.update({ where: { slot }, data: { runId: run.runId } });
  return { action: "started", runId: run.runId };
}
