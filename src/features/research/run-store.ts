import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { db } from "@/lib/db";
import { Prisma } from "@/generated/prisma/client";
import type { OffTopicItem, ResearchRun } from "./types";

const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const FINISHED_STAGES = ["completed", "failed", "cancelled"];
/**
 * A run with no step for this long is abandoned: it no longer blocks a new run, and the next read
 * stops it for good (its page was closed; resuming hours later would research a stale window).
 */
export const ACTIVE_MS = 30 * 60_000;

/** The official-text passage an evidence item was matched on. Server-only; never sent to a browser. */
export type EvidencePassage = { text: string; organisation: string; url: string };

/** Only server-generated UUIDs are looked up. */
export function isRunId(id: string): boolean {
  return RUN_ID.test(id);
}

/**
 * JSON for a jsonb column. PostgreSQL rejects the NUL character in jsonb text, and one stray NUL
 * in a publisher's title made every save of a run fail, so it is removed.
 */
const clean = (value: unknown) =>
  JSON.parse(JSON.stringify(value).replace(/(?<!\\)\\u0000/g, "")) as Prisma.InputJsonValue;
const json = (run: ResearchRun) => clean(run);

/**
 * The step lock this request holds (its token), carried through everything a step does (also the
 * saves made deep inside verification). Saves made under it only land while the lock is still ours.
 */
const stepScope = new AsyncLocalStorage<{ runId: string; lock: string }>();

/**
 * The database's clock as UTC. Lock times are compared only with this, never with an app server's
 * clock, so servers with skewed clocks can't take a lock early. The columns are TIMESTAMP without a
 * time zone holding UTC (Prisma's convention); the session time zone may not be UTC.
 */
const DB_NOW = Prisma.sql`(now() AT TIME ZONE 'UTC')`;
const until = (ms: number) => Prisma.sql`${DB_NOW} + ${ms} * interval '1 millisecond'`;

/**
 * Runs `fn` as the holder of `lock` on `runId` (see saveRun), renewing the lock every third of
 * `leaseMs` while it runs. A renewal that finds the lock taken over does nothing; the step notices
 * through `stepInterrupted` and its saves are discarded.
 */
export async function runWithLock<T>(
  runId: string,
  lock: string,
  leaseMs: number,
  fn: () => Promise<T>,
): Promise<T> {
  const timer = setInterval(() => {
    renewStep(runId, lock, leaseMs).catch((e: unknown) =>
      console.error("renewStep failed", runId, e),
    );
  }, leaseMs / 3);
  try {
    return await stepScope.run({ runId, lock }, fn);
  } finally {
    clearInterval(timer);
  }
}

/** Advisory lock id that serialises "is a run going? then start/resume one". */
const START_LOCK = 0x4c656d6f; // "Lemo"

/** Saves a new run. */
export async function createRun(run: ResearchRun, createdById?: string): Promise<void> {
  await db().researchRun.create({
    data: { id: run.runId, stage: run.stage, data: json(run), createdById },
  });
}

/**
 * Saves a new run unless another run is going, atomically: two simultaneous starts can't both
 * pass the check (a transaction-scoped advisory lock serialises them). Returns the active run's id
 * when one is going, else null (created).
 */
export async function createRunIfIdle(
  run: ResearchRun,
  createdById?: string,
): Promise<string | null> {
  return db().$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${START_LOCK})`;
    const active = await activeRunId(tx);
    if (active) return active;
    await tx.researchRun.create({
      data: { id: run.runId, stage: run.stage, data: json(run), createdById },
    });
    return null;
  });
}

/**
 * An unfinished run with a step running or one recently: it is going (its page is open). An
 * unfinished run that is not active is abandoned and is stopped on its next read.
 */
export function isActive(row: { stage: string; updatedAt: Date; stepLockUntil: Date | null }) {
  const now = Date.now();
  return (
    !FINISHED_STAGES.includes(row.stage) &&
    (row.updatedAt.getTime() > now - ACTIVE_MS ||
      (row.stepLockUntil !== null && row.stepLockUntil.getTime() > now))
  );
}

/** The unfinished run that stepped recently, if any (only one run at a time). */
export async function activeRunId(
  client: Pick<ReturnType<typeof db>, "researchRun"> = db(),
): Promise<string | null> {
  const row = await client.researchRun.findFirst({
    where: {
      stage: { notIn: FINISHED_STAGES },
      updatedAt: { gt: new Date(Date.now() - ACTIVE_MS) },
    },
    select: { id: true },
  });
  return row?.id ?? null;
}

/** The most recently created run, if any. */
export async function latestRunId(): Promise<string | null> {
  const row = await db().researchRun.findFirst({
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  return row?.id ?? null;
}

/**
 * Stops an unfinished run: finished work (stories, verifications, drafts) is kept, stories still
 * waiting are marked not verified.
 */
export function stopRun(run: ResearchRun, detail: string): void {
  run.stage = "cancelled";
  run.currentStep = null;
  run.error = null;
  run.finishedAt = new Date().toISOString();
  run.stageDetail = detail;
  for (const c of run.candidates) {
    if (c.status === "queued" || c.status === "pending_evidence" || c.status === "verifying") {
      c.status = "not_processed";
      c.statusReason = "Not verified: the research run was stopped.";
    }
  }
  run.counts.notProcessed = run.candidates.filter((c) => c.status === "not_processed").length;
  delete run.verifyPass;
  delete run.draftPass;
}

/**
 * The run snapshot with its owner (never the evidence passages). An abandoned run is shown as
 * stopped; it is stopped in the database only with `stopAbandoned` (actions that change the run),
 * so reading a run never writes.
 */
export async function getRun(
  runId: string,
  { stopAbandoned = false }: { stopAbandoned?: boolean } = {},
): Promise<ResearchRun | undefined> {
  if (!isRunId(runId)) return undefined;
  const row = await db().researchRun.findUnique({
    where: { id: runId },
    select: { data: true, stage: true, updatedAt: true, stepLockUntil: true, createdById: true },
  });
  if (!row) return undefined;
  const run = row.data as unknown as ResearchRun;
  if (row.createdById) run.startedById = row.createdById;
  else delete run.startedById;
  // A run cancelled by hand in the database (only the stage column changed) stays cancelled.
  if (row.stage === "cancelled" && run.stage !== "cancelled") {
    run.stage = "cancelled";
    run.currentStep = null;
  }
  if (!FINISHED_STAGES.includes(run.stage) && !isActive(row)) {
    stopRun(run, "Stopped: no progress for 30 minutes (the page running it was closed)");
    if (stopAbandoned)
      await db().researchRun.updateMany({
        where: { id: runId, stage: row.stage },
        data: { stage: run.stage, data: json(run) },
      });
  }
  return run;
}

// Saves for one run are chained so an older snapshot never overwrites a newer one.
const writes = ((globalThis as { __runWrites?: Map<string, Promise<unknown>> }).__runWrites ??=
  new Map());

/**
 * Saves the run snapshot. Resolves true when written, false when it may not be written: the run was
 * cancelled meanwhile, or this save belongs to a step that no longer holds the run's lock (its lock
 * expired and another request took over, or the run was resumed). Rejects when the database fails,
 * so a step never reports progress that was not saved.
 */
export function saveRun(run: ResearchRun): Promise<boolean> {
  const data = json(structuredClone(run));
  const scope = stepScope.getStore();
  const lock = scope?.runId === run.runId ? scope.lock : undefined;
  const next = (writes.get(run.runId) ?? Promise.resolve()).then(async () => {
    // A cancelled run stays cancelled: a step still running when the editor cancelled must not
    // write its (older) stage back over the cancellation.
    const { count } = await db().researchRun.updateMany({
      where: { id: run.runId, stage: { not: "cancelled" }, ...(lock && { stepLockToken: lock }) },
      data: { stage: run.stage, data },
    });
    return count === 1;
  });
  writes.set(
    run.runId,
    next.catch(() => {}),
  );
  return next;
}

/** The token of the lock the current step holds on `runId`, if any. */
export function heldLock(runId: string): string | undefined {
  const scope = stepScope.getStore();
  return scope?.runId === runId ? scope.lock : undefined;
}

/** Thrown when a step that lost its lock tries to write; nothing was written. */
export class LockLostError extends Error {
  constructor() {
    super("This step no longer holds the research run; its result was discarded");
  }
}

/**
 * Adds evidence passages for drafting (merged in the database, so parallel stories don't clash).
 * Inside a step, only while the step still holds the run: a step that lost its lock must not
 * replace passages the newer holder's claims point to (LockLostError).
 */
export async function saveEvidence(
  runId: string,
  passages: Record<string, EvidencePassage>,
): Promise<void> {
  const lock = heldLock(runId);
  const fence = lock ? Prisma.sql` AND "stepLockToken" = ${lock}::uuid` : Prisma.empty;
  const count = await db()
    .$executeRaw`UPDATE "ResearchRun" SET "evidence" = "evidence" || ${JSON.stringify(clean(passages))}::jsonb WHERE "id" = ${runId}::uuid${fence}`;
  if (lock && count === 0) throw new LockLostError();
}

/** Replaces the stories discovery dropped as off-topic (kept out of the polled run snapshot). */
export async function saveOffTopic(runId: string, items: OffTopicItem[]): Promise<void> {
  const lock = heldLock(runId);
  const { count } = await db().researchRun.updateMany({
    where: { id: runId, ...(lock && { stepLockToken: lock }) },
    data: { offTopic: clean(items) },
  });
  if (lock && count === 0) throw new LockLostError();
}

/**
 * Why the current step must start no new work on `runId` (no more API calls), or null: the run was
 * cancelled meanwhile, or this step's lock was taken over. Checked before each story and each draft.
 */
export async function stepInterrupted(runId: string): Promise<string | null> {
  const row = await db().researchRun.findUnique({
    where: { id: runId },
    select: { stage: true, stepLockToken: true },
  });
  if (!row || row.stage === "cancelled") return "The research run was stopped.";
  const lock = heldLock(runId);
  if (lock && row.stepLockToken !== lock) return "This step lost its hold on the research run.";
  return null;
}

/** Stories discovery dropped as off-topic; empty for older runs or an unknown id. */
export async function loadOffTopic(runId: string): Promise<OffTopicItem[]> {
  if (!isRunId(runId)) return [];
  const row = await db().researchRun.findUnique({
    where: { id: runId },
    select: { offTopic: true },
  });
  return (row?.offTopic ?? []) as unknown as OffTopicItem[];
}

/**
 * What a poll needs to tell whether a run changed: its stage, when it was last saved, and its step
 * lock (to tell a live run from an abandoned one). Three small columns, never the run's data.
 */
export async function getRunVersion(runId: string) {
  if (!isRunId(runId)) return undefined;
  return (
    (await db().researchRun.findUnique({
      where: { id: runId },
      select: { stage: true, updatedAt: true, stepLockUntil: true },
    })) ?? undefined
  );
}

/** A run's version as a poll sends it back: when it was last saved, and its stage column (which a
 * hand-made cancellation in the database changes alone). */
export function runVersionTag(row: { stage: string; updatedAt: Date }): string {
  return `${row.updatedAt.toISOString()}.${row.stage}`;
}

/**
 * True when a poll that already has the snapshot saved at `since` can skip downloading it again:
 * nothing was saved since, and the run is finished or still live (an abandoned run must be fetched
 * in full, because reading it is what shows it as stopped).
 */
export function unchangedSince(
  row: { stage: string; updatedAt: Date; stepLockUntil: Date | null },
  since: string,
): boolean {
  return runVersionTag(row) === since && (FINISHED_STAGES.includes(row.stage) || isActive(row));
}

/** Evidence passages of a run; empty when it has none. */
export async function loadEvidence(runId: string): Promise<Record<string, EvidencePassage>> {
  if (!isRunId(runId)) return {};
  const row = await db().researchRun.findUnique({
    where: { id: runId },
    select: { evidence: true },
  });
  return (row?.evidence ?? {}) as Record<string, EvidencePassage>;
}

/**
 * Takes the run for one step for `ms` (database clock). Returns the lock's token (needed to renew,
 * release and save while holding it), or null when another request or worker holds the run.
 * Atomic: the conditional update succeeds for exactly one caller.
 */
export async function claimStep(runId: string, ms: number): Promise<string | null> {
  const rows = await db().$queryRaw<{ token: string }[]>`
    UPDATE "ResearchRun"
    SET "stepLockToken" = gen_random_uuid(), "stepLockUntil" = ${until(ms)}
    WHERE "id" = ${runId}::uuid AND ("stepLockUntil" IS NULL OR "stepLockUntil" < ${DB_NOW})
    RETURNING "stepLockToken"::text AS token`;
  return rows[0]?.token ?? null;
}

/**
 * Extends the lock to `ms` from now (database clock) while `lock` still holds it. False when it was
 * taken over: another request claimed the run after this lock expired.
 */
export async function renewStep(runId: string, lock: string, ms: number): Promise<boolean> {
  const count = await db().$executeRaw`
    UPDATE "ResearchRun" SET "stepLockUntil" = ${until(ms)}
    WHERE "id" = ${runId}::uuid AND "stepLockToken" = ${lock}::uuid`;
  return count === 1;
}

/** How long a short action (resume, retry, verify one story) holds the run. */
const ACTION_LOCK_MS = 30_000;

/**
 * Runs `fn` while holding the run's lock briefly, so it can't interleave with a running step or a
 * second click (its saves only land while the lock is held). Null when the run is busy.
 */
export async function withRunLock<T>(
  runId: string,
  fn: (lock: string) => Promise<T>,
): Promise<T | null> {
  const lock = await claimStep(runId, ACTION_LOCK_MS);
  if (!lock) return null;
  try {
    return await runWithLock(runId, lock, ACTION_LOCK_MS, () => fn(lock));
  } finally {
    await releaseStep(runId, lock);
  }
}

/**
 * Saves a run reopened by resume (saveRun never writes over a cancelled run), while the caller
 * holds the run's lock (`lock`), so no earlier step can still be writing. Atomic with the
 * one-run-at-a-time check. Returns "busy" when another run is going, "stale" when it was no longer
 * stopped (resumed twice at once), else "ok". The lock is kept; the caller releases it.
 */
export async function saveReopenedRun(
  run: ResearchRun,
  lock: string,
): Promise<"ok" | "busy" | "stale"> {
  return db().$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${START_LOCK})`;
    const active = await activeRunId(tx);
    if (active && active !== run.runId) return "busy";
    const { count } = await tx.researchRun.updateMany({
      where: { id: run.runId, stage: { in: ["cancelled", "failed"] }, stepLockToken: lock },
      data: { stage: run.stage, data: json(structuredClone(run)) },
    });
    return count === 1 ? "ok" : "stale";
  });
}

/** Deletes a run and its articles. False when it doesn't exist. */
export async function deleteRun(runId: string): Promise<boolean> {
  if (!isRunId(runId)) return false;
  const { count } = await db().researchRun.deleteMany({ where: { id: runId } });
  return count === 1;
}

/**
 * Releases the step lock after the step's snapshot is saved, only if it is still `lock`: a step
 * that outlived its lock must not free the lock another request now holds.
 */
export async function releaseStep(runId: string, lock: string): Promise<void> {
  await writes.get(runId);
  // updateMany: the run may have been deleted by an admin while this step ran.
  await db().researchRun.updateMany({
    where: { id: runId, stepLockToken: lock },
    data: { stepLockUntil: null, stepLockToken: null },
  });
}
