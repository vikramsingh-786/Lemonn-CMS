import "server-only";
import { createHash, randomUUID } from "node:crypto";
import type { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { FetchError } from "@/lib/safe-fetch";
import { heldLock, LockLostError, saveRun } from "./run-store";
import type { ResearchRun } from "./types";

/**
 * The operation journal (OperationResult): every paid provider request of a run, so that
 * - spend survives a crash: each HTTP attempt is reserved in the database BEFORE it is sent, and
 *   the stage's budget is checked against the reserved total (never refunded: a timed-out or failed
 *   request may still have been billed);
 * - a retried or duplicated step reuses a completed result instead of calling the provider again
 *   (same run, pass, stage and request; any change to the request is a different operation).
 * A crash after the provider answered but before the result was recorded leaves the operation
 * "pending": it is called again (counted again) and its lost attempt is recorded as `uncertain`.
 * Neither provider supports idempotency keys, so this is at-least-once calling with exactly-once
 * recording, never exactly-once execution.
 */

export type Stage = "discover" | "rank" | "verify" | "draft";
export type Provider = "gemini" | "tavily";

/** Where a stage's provider calls are journaled and how many attempts its budget allows. */
export type Ledger = {
  runId: string;
  stage: Stage;
  passId: string;
  /** Attempts allowed per provider; counted per pass, or across the run when `perRun`. */
  limits: Partial<Record<Provider, number>>;
  perRun?: boolean;
};

/** What a provider call returns to the journal: its validated output and the usage it reported. */
export type Executed<T> = { value: T; usage?: Record<string, number> | null };

/** UTC, like every timestamp Prisma writes (the session time zone may not be UTC). */
const UTC_NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** JSON with object keys sorted, so the same request always hashes the same. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v,
  );
}

/** The operation's identity: run, pass, stage, provider and the full request (never the key). */
export function operationKey(ledger: Ledger, provider: Provider, request: unknown) {
  const inputHash = sha256(canonical(request));
  const key = sha256(canonical([ledger.runId, ledger.passId, ledger.stage, provider, inputHash]));
  return { key, inputHash };
}

/**
 * The current pass id of `stage`, created (and saved with the run, before any provider call) when
 * the stage has none: a step retried after a crash finds the same id and reuses its operations.
 */
export async function passIdFor(run: ResearchRun, stage: Stage): Promise<string> {
  const ids = (run.passIds ??= {});
  if (ids[stage]) return ids[stage];
  ids[stage] = randomUUID();
  if (!(await saveRun(run))) throw new LockLostError();
  return ids[stage];
}

/** Thrown out of an attempt when another holder completed the same operation meanwhile. */
class CompletedElsewhere extends Error {
  constructor(readonly result: unknown) {
    super("Operation completed by another holder");
  }
}

// One promise per operation key in this process: identical requests made at the same time (two
// stories searching the same filing) share one provider call.
const inflight = ((
  globalThis as { __operationsInflight?: Map<string, Promise<unknown>> }
).__operationsInflight ??= new Map());

/**
 * Runs one provider request as a journaled operation. `execute` makes the HTTP attempts and must
 * call `reserve` before each one (it throws when the budget is spent, the run was cancelled or this
 * step lost its lock: no request is sent then). Without a ledger (tests, tools) it simply executes.
 */
export async function runOperation<T>(
  ledger: Ledger | undefined,
  provider: Provider,
  request: unknown,
  output: z.ZodType<T>,
  execute: (reserve: () => Promise<void>) => Promise<Executed<T>>,
): Promise<T> {
  if (!ledger) return (await execute(async () => {})).value;
  const { key, inputHash } = operationKey(ledger, provider, request);
  const running = inflight.get(key);
  if (running) return running as Promise<T>;
  const promise = journaled(ledger, provider, key, inputHash, output, execute);
  inflight.set(key, promise);
  try {
    return await promise;
  } finally {
    inflight.delete(key);
  }
}

async function journaled<T>(
  ledger: Ledger,
  provider: Provider,
  key: string,
  inputHash: string,
  output: z.ZodType<T>,
  execute: (reserve: () => Promise<void>) => Promise<Executed<T>>,
): Promise<T> {
  const done = await db().operationResult.findUnique({
    where: { key },
    select: { status: true, result: true },
  });
  if (done?.status === "completed") {
    const reused = output.safeParse(done.result);
    if (reused.success) return reused.data;
    // A stored result that no longer validates (the schema changed) is not reused.
  }
  let reserved = false;
  try {
    const { value, usage } = await execute(async () => {
      await reserveAttempt(ledger, provider, key, inputHash);
      reserved = true;
    });
    await db().operationResult.updateMany({
      // The first completion wins; a completed result is never replaced.
      where: { key, status: { not: "completed" } },
      data: {
        status: "completed",
        result: value as Prisma.InputJsonValue,
        usage: usage ? (usage as Prisma.InputJsonValue) : Prisma.DbNull,
        error: null,
      },
    });
    return value;
  } catch (e) {
    if (e instanceof CompletedElsewhere) {
      const reused = output.safeParse(e.result);
      if (reused.success) return reused.data;
    }
    if (reserved)
      await db()
        .operationResult.updateMany({
          where: { key, status: "pending" },
          data: { status: "failed", error: e instanceof FetchError ? e.message : "Failed" },
        })
        .catch((err: unknown) => console.error("operation failure not recorded", key, err));
    throw e;
  }
}

/**
 * Reserves one HTTP attempt of the operation `key`, atomically with the budget check: the run's row
 * is locked (FOR UPDATE) so parallel stories of one step can't both take the last attempt. Refuses
 * (sends nothing) when the run was cancelled, when this step no longer holds the run, when the
 * stage's budget is spent, or when the operation was completed meanwhile (CompletedElsewhere).
 */
async function reserveAttempt(ledger: Ledger, provider: Provider, key: string, inputHash: string) {
  const limit = ledger.limits[provider] ?? 0;
  const lock = heldLock(ledger.runId) ?? null;
  await db().$transaction(async (tx) => {
    const [run] = await tx.$queryRaw<{ stage: string; token: string | null }[]>`
      SELECT "stage", "stepLockToken"::text AS token FROM "ResearchRun"
      WHERE "id" = ${ledger.runId}::uuid FOR UPDATE`;
    if (!run || run.stage === "cancelled")
      throw new FetchError("budget", "The research run was stopped");
    if (lock && run.token !== lock) throw new LockLostError();
    const [spent] = await tx.$queryRaw<{ used: number }[]>`
      SELECT COALESCE(SUM("attempts"), 0)::int AS used FROM "OperationResult"
      WHERE "runId" = ${ledger.runId}::uuid AND "stage" = ${ledger.stage}
        AND "provider" = ${provider}
        ${ledger.perRun ? Prisma.empty : Prisma.sql`AND "passId" = ${ledger.passId}`}`;
    if ((spent?.used ?? 0) >= limit)
      throw new FetchError(
        "budget",
        `${provider === "gemini" ? "Gemini" : "Tavily"} call limit for ${ledger.stage} (${limit}) reached`,
      );
    const rows = await tx.$queryRaw<{ status: string; result: unknown }[]>`
      INSERT INTO "OperationResult"
        ("key", "runId", "passId", "stage", "provider", "inputHash", "status", "attempts", "holder",
         "createdAt", "updatedAt")
      VALUES (${key}, ${ledger.runId}::uuid, ${ledger.passId}, ${ledger.stage}, ${provider},
        ${inputHash}, 'pending', 1, ${lock}::uuid, ${UTC_NOW}, ${UTC_NOW})
      ON CONFLICT ("key") DO UPDATE SET
        "attempts" = "OperationResult"."attempts" + 1,
        -- Pending under another holder: that holder stopped before recording an outcome.
        "uncertain" = "OperationResult"."uncertain" + CASE
          WHEN "OperationResult"."status" = 'pending'
            AND "OperationResult"."holder" IS DISTINCT FROM EXCLUDED."holder" THEN 1 ELSE 0 END,
        "status" = 'pending', "holder" = EXCLUDED."holder", "error" = NULL,
        "updatedAt" = ${UTC_NOW}
      WHERE "OperationResult"."status" <> 'completed'
      RETURNING "status", "result"`;
    if (rows.length === 0) {
      const done = await tx.operationResult.findUnique({
        where: { key },
        select: { result: true },
      });
      throw new CompletedElsewhere(done?.result);
    }
  });
}

/** Attempts reserved per provider across the whole run (what the run has spent, crashes included). */
export async function reservedAttempts(runId: string): Promise<Record<Provider, number>> {
  const rows = await db().operationResult.groupBy({
    by: ["provider"],
    where: { runId },
    _sum: { attempts: true },
  });
  const sum = (p: Provider) => rows.find((r) => r.provider === p)?._sum.attempts ?? 0;
  return { gemini: sum("gemini"), tavily: sum("tavily") };
}
