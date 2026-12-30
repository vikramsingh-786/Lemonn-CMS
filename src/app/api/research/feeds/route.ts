import { connection } from "next/server";
import { pollOfficialFeeds } from "@/features/research/official-index";
import { cronAuthorized } from "@/lib/cron-auth";
import { databaseReachable } from "@/lib/db-errors";
import { workerEnv } from "@/lib/env";

export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * Reads the official feeds (SEBI, RBI, NSE, BSE) and nothing else: for a cron-job.org job outside
 * the tick's hours (nights and weekends; `Authorization: Bearer CRON_SECRET`). NSE's announcements
 * feed keeps only its latest ~185 entries, so filings made after the last tick (20:55) had
 * scrolled off by the next morning. Never starts or drives a run. Exempt from the session check in
 * proxy.ts; this secret is its only authentication.
 */
export async function GET(request: Request) {
  await connection();
  if (!cronAuthorized(request, workerEnv().CRON_SECRET))
    return Response.json({ status: "unauthorized" }, { status: 401, headers: NO_STORE });
  // As the tick: the database down is a 200, so cron-job.org keeps the job on.
  const database = await databaseReachable();
  if (!database.ok) {
    console.warn("feeds skipped: database unavailable:", database.reason);
    return Response.json(
      { status: "database unavailable", reason: database.reason },
      { headers: NO_STORE },
    );
  }
  const feeds = await pollOfficialFeeds();
  return Response.json({ status: "ok", feeds }, { headers: NO_STORE });
}
