import "server-only";
import { db } from "@/lib/db";
import { workerEnv } from "@/lib/env";

/**
 * The tick calls itself back while there is work (30 Dec 2026), so cron-job.org can call it every
 * 15 minutes and the free database still sleeps between: a research run in progress goes on at
 * once, and a draft tapped Publish on Telegram goes out at once, the next ones 5 minutes apart.
 *
 * A call back is a GET to the tick with ?wait=<ms>&hop=<n>: it answers 202 at once and, after
 * waiting, does a tick's work in the background (tick/route.ts). One chain at a time: the
 * WorkerTick row "chain" holds when the pending call back wakes; a cron tick or a Telegram tap
 * that finds one pending leaves it alone.
 */
export const MAX_WAIT_MS = 200_000;
/** A runaway guard: a chain this long stops, and the next cron tick starts a new one. */
export const MAX_HOPS = 60;
const ROW = "chain";

/**
 * Asks for a call back in `delayMs` (at most MAX_WAIT_MS; the woken tick asks again if it is still
 * early). False when a call back is already pending, the chain is too long or the call failed.
 * Never throws.
 */
export async function scheduleTick(
  origin: string,
  delayMs: number,
  hop = 0,
  fetchFn: typeof fetch = fetch,
): Promise<boolean> {
  if (hop >= MAX_HOPS) return false;
  try {
    const wait = Math.min(Math.max(0, Math.round(delayMs)), MAX_WAIT_MS);
    const now = new Date();
    const wakes = new Date(now.getTime() + wait);
    // Taken only when no call back is pending (the row's time has passed): one chain at a time.
    const taken = await db().$executeRaw`
      INSERT INTO "WorkerTick" ("id", "at") VALUES (${ROW}, ${wakes})
      ON CONFLICT ("id") DO UPDATE SET "at" = EXCLUDED."at" WHERE "WorkerTick"."at" <= ${now}`;
    if (taken === 0) return false;
    const url = new URL("/api/research/tick", origin);
    url.searchParams.set("wait", String(wait));
    url.searchParams.set("hop", String(hop + 1));
    const response = await fetchFn(url, {
      headers: { authorization: `Bearer ${workerEnv().CRON_SECRET}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (response.status !== 202) {
      console.error("tick call back refused", response.status);
      await release();
      return false;
    }
    return true;
  } catch (e) {
    console.error("tick call back failed", e);
    await release().catch(() => {});
    return false;
  }
}

/** A woken call back frees the chain before its work, so it (or anyone) can schedule the next. */
export async function release(): Promise<void> {
  await db().workerTick.upsert({
    where: { id: ROW },
    create: { id: ROW, at: new Date(0) },
    update: { at: new Date(0) },
  });
}
