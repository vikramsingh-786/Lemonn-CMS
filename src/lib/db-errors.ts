import { db } from "@/lib/db";

/**
 * The database can't be used right now, as opposed to a bug in a query: Neon has suspended the
 * project (a Free plan monthly quota used up: "Your account or project has exceeded the quota",
 * SQLSTATE 53000), or the server can't be reached. Pages then show /unavailable and cron routes
 * answer 200 "database unavailable" instead of crashing (30 Dec 2026).
 */
const UNAVAILABLE =
  /exceeded the (?:data transfer |compute time )?quota|\b53000\b|can't reach database server|connection (?:refused|terminated|timed out)|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|endpoint (?:is disabled|has been disabled)|too many connections/i;
const UNAVAILABLE_CODES = new Set(["P1001", "P1002", "P1008", "P1017"]);

export function isDatabaseUnavailable(e: unknown): boolean {
  const seen = new Set<unknown>();
  for (let cur: unknown = e; cur && typeof cur === "object" && !seen.has(cur);) {
    seen.add(cur);
    const err = cur as { code?: unknown; message?: unknown; meta?: unknown; cause?: unknown };
    if (typeof err.code === "string" && UNAVAILABLE_CODES.has(err.code)) return true;
    if (typeof err.message === "string" && UNAVAILABLE.test(err.message)) return true;
    const meta = err.meta as { driverAdapterError?: unknown } | undefined;
    cur = meta?.driverAdapterError ?? err.cause;
  }
  return false;
}

/** Whether the database answers at all (one tiny query); never throws. */
export async function databaseReachable(): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    await db().$queryRaw`SELECT 1`;
    return { ok: true };
  } catch (e) {
    if (!isDatabaseUnavailable(e)) throw e;
    return { ok: false, reason: e instanceof Error ? e.message.trim().split("\n").at(-1)! : "" };
  }
}
