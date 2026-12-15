import "server-only";
import { formatIst } from "@/features/dashboard/format";
import { db } from "@/lib/db";
import { isRunId } from "./run-store";
import { SCHEDULE_NAME } from "./schedule";

/**
 * When a run ran and who started it ("14 Dec, 08:00 am IST · Scheduled"), for page headings; null
 * when there is no such run.
 */
export async function runTitle(runId: string): Promise<string | null> {
  if (!isRunId(runId)) return null;
  // Only these fields: a run's data holds every story and draft.
  const [row] = await db().$queryRaw<
    { createdAt: Date; owner: string | null; startedBy: string | null }[]
  >`
    SELECT r."createdAt", u.name AS owner, r.data->>'startedBy' AS "startedBy"
    FROM "ResearchRun" r LEFT JOIN "User" u ON u.id = r."createdById"
    WHERE r.id = ${runId}::uuid`;
  if (!row) return null;
  const by = row.owner ?? (row.startedBy === SCHEDULE_NAME ? "Scheduled" : row.startedBy);
  return [formatIst(row.createdAt.toISOString()), by].filter(Boolean).join(" · ");
}
