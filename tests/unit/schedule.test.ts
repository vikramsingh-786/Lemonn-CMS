// Scheduled runs against the QA database: a slot starts once, never over someone's run, within the
// daily cap; a scheduled run that stalled (late ticks) is resumed, one someone stopped is not.
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { ServerEnv } from "@/lib/env";
import { hasDb } from "./qa-db";

const store = await import("@/features/research/run-store");
const { cancelRun } = await import("@/features/research/pipeline");
const { newRun } = await import("@/features/research/discovery");
const { scheduledTick, SCHEDULE_NAME } = await import("@/features/research/schedule");
const { DEFAULT_SOURCES } = await import("@/features/dashboard/data");
const { db } = await import("@/lib/db");

const env: ServerEnv = {
  TAVILY_API_KEY: "t",
  GEMINI_API_KEY: "g",
  GEMINI_MODEL_FAST: "f",
  GEMINI_MODEL_REASONING: "r",
  NEWS_RESEARCH_MAX_VERIFY: 12,
  SIGNUP_ALLOWED_DOMAINS: undefined,
};
const runIds: string[] = [];

/** A schedule whose only time passed two minutes ago (IST), so its slot is due now. */
function dueNow(max = 4) {
  const ist = new Date(Date.now() - 2 * 60_000 + 5.5 * 3_600_000).toISOString();
  // Every day: these tests run on weekends too (the weekday rule has its own test).
  return {
    RESEARCH_SCHEDULE: [ist.slice(11, 16)],
    RESEARCH_SCHEDULE_MAX_PER_DAY: max,
    days: [0, 1, 2, 3, 4, 5, 6],
  };
}
const slotFor = (w: ReturnType<typeof dueNow>) =>
  `${new Date(Date.now() - 2 * 60_000 + 5.5 * 3_600_000).toISOString().slice(0, 10)} ${w.RESEARCH_SCHEDULE[0]}`;

async function stopEverything() {
  for (const id of runIds) {
    const run = await store.getRun(id);
    if (run && !["completed", "failed", "cancelled"].includes(run.stage)) {
      cancelRun(run);
      await db().researchRun.update({
        where: { id },
        data: { stage: run.stage, data: run as object },
      });
    }
  }
}

beforeEach(async () => {
  if (!hasDb) return;
  await stopEverything();
  await db().scheduledRun.deleteMany({});
});

afterAll(async () => {
  if (!hasDb) return;
  await db().scheduledRun.deleteMany({});
  await db().researchRun.deleteMany({ where: { id: { in: runIds } } });
});

describe.skipIf(!hasDb)("scheduled runs (PostgreSQL)", () => {
  it("does nothing without a schedule", async () => {
    expect(
      await scheduledTick({ RESEARCH_SCHEDULE: [], RESEARCH_SCHEDULE_MAX_PER_DAY: 4 }, env),
    ).toBeNull();
  });

  it("starts the due slot once, however many ticks arrive, as the schedule's run", async () => {
    const w = dueNow();
    const results = await Promise.all([scheduledTick(w, env), scheduledTick(w, env)]);
    const started = results.filter((r) => r !== null);
    expect(started).toHaveLength(1);
    expect(started[0]!.action).toBe("started");
    runIds.push(started[0]!.runId);
    const run = (await store.getRun(started[0]!.runId))!;
    expect(run).toMatchObject({ startedBy: SCHEDULE_NAME, stage: "discovering" });
    expect(run.stageDetail).toMatch(/^Scheduled run \(\d\d:\d\d IST\)/);
    // Finished or not, the slot never starts again.
    await stopEverything();
    expect(await scheduledTick(w, env)).toBeNull();
  });

  it("skips the slot when someone's run is going, and doesn't retry it later", async () => {
    const mine = newRun(DEFAULT_SOURCES.slice(0, 1), { start: "", end: "" }, "Editor");
    runIds.push(mine.runId);
    expect(await store.createRunIfIdle(mine)).toBeNull();
    const w = dueNow();
    expect(await scheduledTick(w, env)).toBeNull();
    expect(await db().scheduledRun.findUnique({ where: { slot: slotFor(w) } })).toMatchObject({
      runId: null,
    });
    await stopEverything();
    expect(await scheduledTick(w, env)).toBeNull();
  });

  it("starts no more than the daily cap", async () => {
    const w = dueNow(1);
    await db().scheduledRun.create({ data: { slot: `${slotFor(w).slice(0, 10)} 00:00` } });
    expect(await scheduledTick(w, env)).toBeNull();
  });

  it("resumes a scheduled run that stalled, but not one someone stopped", async () => {
    const w = dueNow();
    const started = (await scheduledTick(w, env))!;
    runIds.push(started.runId);
    // Late ticks: no progress for 40 minutes, so the run reads as stopped.
    await db()
      .$executeRaw`UPDATE "ResearchRun" SET "updatedAt" = (now() AT TIME ZONE 'UTC') - interval '40 minutes', "stepLockUntil" = NULL WHERE "id" = ${started.runId}::uuid`;
    expect(await scheduledTick(w, env)).toEqual({ action: "resumed", runId: started.runId });
    const resumed = (await store.getRun(started.runId))!;
    expect(resumed.stage).toBe("discovering");
    expect(resumed.stageDetail).toBe(`Resumed by ${SCHEDULE_NAME}`);

    // Stopped by a person: left alone.
    await stopEverything();
    expect(await scheduledTick(w, env)).toBeNull();
    expect((await store.getRun(started.runId))!.stage).toBe("cancelled");
  });
});
