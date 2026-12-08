import { createHash, timingSafeEqual } from "node:crypto";
import { connection } from "next/server";
import { recordTick } from "@/features/research/background";
import { driveRun } from "@/features/research/pipeline";
import { pollOfficialFeeds } from "@/features/research/official-index";
import { pruneOldData } from "@/features/research/retention";
import { activeRunId } from "@/features/research/run-store";
import { scheduledTick, type ScheduledAction } from "@/features/research/schedule";
import { serverEnv, workerEnv } from "@/lib/env";

/** Vercel's default and the Pro plan's standard limit. */
export const maxDuration = 300;
/** No new step starts after this, so the last one has the rest of maxDuration to finish. */
const START_STEPS_FOR_MS = 120_000;

const NO_STORE = { "Cache-Control": "no-store" };

/** Constant-time comparison (hashed first so both sides have the same length). */
function sameSecret(given: string, expected: string): boolean {
  const h = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(h(given), h(expected));
}

/**
 * The background worker's tick (every few minutes from GitHub Actions, .github/workflows/
 * research-tick.yml, or a Vercel Pro cron; `Authorization: Bearer CRON_SECRET`): advances the run
 * in progress, if any, for up to START_STEPS_FOR_MS. With none going, it resumes a stalled
 * scheduled run or starts the scheduled run that is due (RESEARCH_SCHEDULE, schedule.ts). Safe to call twice at once or
 * to miss: only the lock holder works, and every step resumes from the last saved checkpoint.
 * Exempt from the session check in proxy.ts; this secret is its only authentication.
 */
export async function GET(request: Request) {
  await connection();
  const worker = workerEnv();
  const { RESEARCH_DRIVER, CRON_SECRET } = worker;
  if (
    !CRON_SECRET ||
    !sameSecret(request.headers.get("authorization") ?? "", `Bearer ${CRON_SECRET}`)
  )
    return Response.json({ status: "unauthorized" }, { status: 401, headers: NO_STORE });
  // Shown on the Runs page, so admins see the trigger is alive; never blocks the tick.
  await recordTick().catch((e: unknown) => console.error("recording the tick failed", e));
  // Official feeds for verification, each at most every 15 minutes; never blocks the run.
  await pollOfficialFeeds().catch((e: unknown) => console.error("official feed poll failed", e));
  if (RESEARCH_DRIVER !== "worker")
    return Response.json({ status: "browser_driver" }, { headers: NO_STORE });
  let runId = await activeRunId();
  let scheduled: ScheduledAction | null = null;
  if (!runId) {
    // A failing schedule never fails the tick (the next one tries again).
    scheduled = await scheduledTick(worker, serverEnv()).catch((e: unknown) => {
      console.error("scheduled run failed to start", e);
      return null;
    });
    runId = scheduled?.runId ?? null;
    // Housekeeping a few times a weekday, when the schedule starts a run (not on every tick).
    if (scheduled?.action === "started")
      await pruneOldData().catch((e: unknown) => console.error("pruning old data failed", e));
  }
  if (!runId) return Response.json({ status: "idle" }, { headers: NO_STORE });
  const result = await driveRun(runId, serverEnv(), Date.now() + START_STEPS_FOR_MS);
  return Response.json(
    {
      runId,
      status: result.status,
      ...(result.status === "done" && { stage: result.run.stage }),
      ...(scheduled && { scheduled: scheduled.action }),
    },
    { headers: NO_STORE },
  );
}
