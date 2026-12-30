import { after, connection } from "next/server";
import { autopilotStep } from "@/features/articles/autopilot";
import { pingWebSub } from "@/features/articles/websub";
import { recordTick } from "@/features/research/background";
import { driveRun } from "@/features/research/pipeline";
import { pollOfficialFeeds } from "@/features/research/official-index";
import { MAX_WAIT_MS, release, scheduleTick } from "@/features/research/continue";
import { cleanupOldRuns } from "@/features/research/retention";
import { activeRunId, FINISHED_STAGES } from "@/features/research/run-store";
import { scheduledTick, type ScheduledAction } from "@/features/research/schedule";
import { cronAuthorized } from "@/lib/cron-auth";
import { databaseReachable } from "@/lib/db-errors";
import { serverEnv, workerEnv } from "@/lib/env";

/** Vercel's default and the Pro plan's standard limit. */
export const maxDuration = 300;
/** No new step starts after this, so the last one has the rest of maxDuration to finish. */
const START_STEPS_FOR_MS = 120_000;
/** The autopilot's steps must end by this long into the tick (maxDuration less a margin). */
const AUTOPILOT_UNTIL_MS = 285_000;

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * The background worker's tick (every 5 minutes on weekdays from cron-job.org, or a Vercel Pro
 * cron; `Authorization: Bearer CRON_SECRET`): advances the run
 * in progress, if any, for up to START_STEPS_FOR_MS. With none going, it resumes a stalled
 * scheduled run or starts the scheduled run that is due (RESEARCH_SCHEDULE, schedule.ts). Safe to call twice at once or
 * to miss: only the lock holder works, and every step resumes from the last saved checkpoint.
 * Exempt from the session check in proxy.ts; this secret is its only authentication.
 *
 * While there is work it calls itself back (research/continue.ts): a run in progress at once, the
 * autopilot's next step when it is due (a send 5 minutes after the last). So cron-job.org can call
 * every 15 minutes and the free database sleeps between, while Publish on Telegram still goes out
 * at once and 5 minutes apart. A call back (?wait=&hop=) answers 202 and works in the background.
 */
export async function GET(request: Request) {
  await connection();
  const started = Date.now();
  const { CRON_SECRET } = workerEnv();
  if (!cronAuthorized(request, CRON_SECRET))
    return Response.json({ status: "unauthorized" }, { status: 401, headers: NO_STORE });
  const url = new URL(request.url);
  const hop = Number(url.searchParams.get("hop") ?? 0) || 0;
  if (url.searchParams.has("wait")) {
    // A call back: answered at once, so the caller isn't kept; the work runs after the wait.
    const wait = Math.min(Math.max(Number(url.searchParams.get("wait")) || 0, 0), MAX_WAIT_MS);
    after(async () => {
      await new Promise((r) => setTimeout(r, wait));
      await release().catch((e: unknown) => console.error("tick chain release failed", e));
      const { next } = await work(started);
      if (next !== null) await scheduleTick(url.origin, next, hop);
    });
    return Response.json({ status: "continuing", wait }, { status: 202, headers: NO_STORE });
  }
  const { body, next } = await work(started);
  if (next !== null) after(() => scheduleTick(url.origin, next).then(() => {}));
  return Response.json(body, { headers: NO_STORE });
}

/** One tick's work (from `started`, the call's start); `next`: when to call back (null: no work). */
async function work(started: number): Promise<{ body: object; next: number | null }> {
  const worker = workerEnv();
  // The database down (Neon's monthly quota used up, say): nothing to do, and a 200 so cron-job.org
  // doesn't disable the job; the ticks pick up again by themselves once it is back.
  const database = await databaseReachable();
  if (!database.ok) {
    console.warn("tick skipped: database unavailable:", database.reason);
    return { body: { status: "database unavailable", reason: database.reason }, next: null };
  }
  // Shown on the Runs page, so admins see the trigger is alive; never blocks the tick.
  await recordTick().catch((e: unknown) => console.error("recording the tick failed", e));
  // Official feeds for verification, each at most every 15 minutes; never blocks the run.
  await pollOfficialFeeds().catch((e: unknown) => console.error("official feed poll failed", e));
  // Every 3 days, on the first tick of the day: delete runs older than the previous run day.
  await cleanupOldRuns().catch((e: unknown) => console.error("cleaning up old runs failed", e));
  // A few minutes after an article goes live: Google's WebSub hub is told the news feed changed.
  await pingWebSub();
  if (worker.RESEARCH_DRIVER !== "worker") {
    const report = await autopilot(started);
    return { body: { status: "browser_driver", autopilot: report }, next: report.nextInMs };
  }
  let runId = await activeRunId();
  let scheduled: ScheduledAction | null = null;
  if (!runId) {
    // A failing schedule never fails the tick (the next one tries again).
    scheduled = await scheduledTick(worker, serverEnv()).catch((e: unknown) => {
      console.error("scheduled run failed to start", e);
      return null;
    });
    runId = scheduled?.runId ?? null;
  }
  if (!runId) {
    const report = await autopilot(started);
    return { body: { status: "idle", autopilot: report }, next: report.nextInMs };
  }
  const result = await driveRun(runId, serverEnv(), started + START_STEPS_FOR_MS);
  const finished = result.status === "done" && FINISHED_STAGES.includes(result.run.stage);
  // A run that just finished leaves the rest of the tick to the autopilot.
  const report = finished ? await autopilot(started) : null;
  return {
    body: {
      runId,
      status: result.status,
      ...(result.status === "done" && { stage: result.run.stage }),
      ...(scheduled && { scheduled: scheduled.action }),
      ...(report && { autopilot: report }),
    },
    // A run still going after this tick's steps: on at once (busy: its holder goes on).
    next: finished ? (report?.nextInMs ?? null) : result.status === "done" ? 0 : null,
  };
}

/**
 * The autopilot (articles/autopilot.ts) in what is left of the tick, when no research run is in
 * progress. Its failures never fail the tick.
 */
async function autopilot(started: number) {
  return autopilotStep(started + AUTOPILOT_UNTIL_MS).catch((e: unknown) => {
    console.error("autopilot failed", e);
    return { status: "error" as const, actions: [], nextInMs: null };
  });
}
