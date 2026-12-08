// Storage housekeeping and the run-poll version check. The pure parts run everywhere; pruning runs
// against the QA database (TEST_DATABASE_URL) and is skipped without one.
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { hasDb } from "./qa-db";

const store = await import("@/features/research/run-store");
const { pruneOldData, OPERATION_KEEP_DAYS, OFF_TOPIC_KEEP_DAYS } =
  await import("@/features/research/retention");
const { newRun } = await import("@/features/research/discovery");
const { DEFAULT_SOURCES } = await import("@/features/dashboard/data");
const { db } = await import("@/lib/db");

const DAY = 24 * 3_600_000;
const runIds: string[] = [];
afterAll(async () => {
  if (hasDb) await db().researchRun.deleteMany({ where: { id: { in: runIds } } });
});

describe("run version (polling)", () => {
  const at = new Date("2026-01-05T04:00:00.000Z");
  it("tags a run by when it was saved and its stage", () => {
    expect(store.runVersionTag({ stage: "verifying", updatedAt: at })).toBe(
      "2026-01-05T04:00:00.000Z.verifying",
    );
  });

  it("is unchanged only for the same save and stage of a finished or live run", () => {
    const live = { stage: "verifying", updatedAt: new Date(), stepLockUntil: null };
    const tag = store.runVersionTag(live);
    expect(store.unchangedSince(live, tag)).toBe(true);
    // Saved again, or its stage column changed by hand: download it.
    expect(store.unchangedSince({ ...live, updatedAt: new Date(Date.now() + 1) }, tag)).toBe(false);
    expect(store.unchangedSince({ ...live, stage: "cancelled" }, tag)).toBe(false);
    // A finished run never changes; an abandoned one must be read in full to show it as stopped.
    const done = { stage: "completed", updatedAt: at, stepLockUntil: null };
    expect(store.unchangedSince(done, store.runVersionTag(done))).toBe(true);
    const abandoned = { stage: "verifying", updatedAt: at, stepLockUntil: null };
    expect(store.unchangedSince(abandoned, store.runVersionTag(abandoned))).toBe(false);
  });
});

describe.skipIf(!hasDb)("pruneOldData (PostgreSQL)", () => {
  it("drops old provider calls and old off-topic lists, and keeps everything else", async () => {
    const now = Date.now();
    const run = newRun(DEFAULT_SOURCES.slice(0, 1), { start: "", end: "" }, "Test");
    run.stage = "completed";
    runIds.push(run.runId);
    await store.createRun(run);
    const old = new Date(now - (OFF_TOPIC_KEEP_DAYS + 5) * DAY);
    await db().researchRun.update({
      where: { id: run.runId },
      data: { createdAt: old, offTopic: [{ title: "x", url: "https://e.com/x" }] },
    });
    const op = (daysAgo: number) => ({
      key: randomUUID(),
      runId: run.runId,
      passId: "p",
      stage: "verify",
      provider: "gemini",
      inputHash: "h",
      status: "completed",
      attempts: 1,
      createdAt: new Date(now - daysAgo * DAY),
    });
    const keep = op(OPERATION_KEEP_DAYS - 1);
    const drop = op(OPERATION_KEEP_DAYS + 1);
    await db().operationResult.createMany({ data: [keep, drop] });
    const before = (await store.getRunVersion(run.runId))!;

    const result = await pruneOldData(now);
    expect(result.operations).toBeGreaterThanOrEqual(1);
    const left = await db().operationResult.findMany({ where: { runId: run.runId } });
    expect(left.map((o) => o.key)).toEqual([keep.key]);
    expect(await store.loadOffTopic(run.runId)).toEqual([]);
    // The run itself is untouched, and pruning doesn't make polling pages download it again.
    const after = (await store.getRunVersion(run.runId))!;
    expect(store.runVersionTag(after)).toBe(store.runVersionTag(before));
    expect((await store.getRun(run.runId))?.runId).toBe(run.runId);

    // Already empty: nothing to do the second time.
    expect((await pruneOldData(now)).offTopic).toBe(0);
  });
});
