// Background execution against the QA database: the lease (database clock, token, renewal),
// fencing of stale holders, and stepOnce/driveRun under concurrency, crashes and cancellation.
// The pipeline stages are mocked: no provider is called.
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ResearchRun } from "@/features/research/types";
import type { ServerEnv } from "@/lib/env";
import { candidate } from "./fixtures";
import { hasDb } from "./qa-db";

/** Simulated verification: each step takes `stepMs`; we record how many run at the same time. */
const probe = { running: 0, maxRunning: 0, calls: 0, stepMs: 30, stepsToFinish: 3 };
vi.mock("@/features/research/verify", () => ({
  beginVerifyPass: vi.fn(),
  queueStory: vi.fn(),
  verifyStep: vi.fn(async (run: ResearchRun) => {
    probe.calls++;
    probe.running++;
    probe.maxRunning = Math.max(probe.maxRunning, probe.running);
    await new Promise((r) => setTimeout(r, probe.stepMs));
    probe.running--;
    run.counts.processed = (run.counts.processed ?? 0) + 1;
    return run.counts.processed >= probe.stepsToFinish;
  }),
}));
vi.mock("@/features/research/draft", () => ({ draftStep: vi.fn(async () => true) }));
vi.mock("@/features/research/discovery", () => ({ discoverStep: vi.fn() }));
vi.mock(import("@/features/research/rank"), async (importOriginal) => ({
  ...(await importOriginal()),
  rankRun: vi.fn(),
}));

const store = await import("@/features/research/run-store");
const { stepOnce, driveRun, cancelRun } = await import("@/features/research/pipeline");
const { db } = await import("@/lib/db");
const ids: string[] = [];
const env = {} as ServerEnv; // stages are mocked; nothing reads it

function makeRun(stage: ResearchRun["stage"]): ResearchRun {
  const runId = randomUUID();
  ids.push(runId);
  return {
    runId,
    sourceIds: ["mint-markets"],
    window: { start: "", end: "" },
    stage,
    currentStep: null,
    stageDetail: "",
    startedAt: new Date().toISOString(),
    finishedAt: null,
    draftTarget: 10,
    coverage: [],
    items: [],
    excluded: [],
    draftQueue: [],
    topicCounts: {},
    counts: { processed: 0, verified: 0 } as ResearchRun["counts"],
    candidates: [candidate({ status: "queued" })],
    drafts: [],
    warnings: [],
    errorCounts: {},
    timings: [],
    shortfallReasons: [],
    error: null,
  };
}

const lockRow = (runId: string) =>
  db().researchRun.findUniqueOrThrow({
    where: { id: runId },
    select: { stepLockUntil: true, stepLockToken: true, evidence: true, offTopic: true },
  });

/** Makes the current lease on `runId` expired (as if its holder crashed or stalled). */
const expire = (runId: string) =>
  db()
    .$executeRaw`UPDATE "ResearchRun" SET "stepLockUntil" = (now() AT TIME ZONE 'UTC') - interval '1 second' WHERE id = ${runId}::uuid`;

beforeEach(() => {
  Object.assign(probe, { running: 0, maxRunning: 0, calls: 0, stepMs: 30, stepsToFinish: 3 });
});

afterAll(async () => {
  if (hasDb) await db().researchRun.deleteMany({ where: { id: { in: ids } } });
});

describe.skipIf(!hasDb)("lease (PostgreSQL clock and token)", () => {
  it("sets the expiry from the database clock in UTC, whatever the session time zone", async () => {
    const run = makeRun("processing");
    await store.createRun(run);
    const before = Date.now();
    const token = await store.claimStep(run.runId, 60_000);
    const { stepLockUntil, stepLockToken } = await lockRow(run.runId);
    expect(stepLockToken).toBe(token);
    // A session-time-zone bug would put this hours away (the local server is Asia/Kolkata).
    expect(Math.abs(stepLockUntil!.getTime() - (before + 60_000))).toBeLessThan(5_000);
  });

  it("renews only for the holder, and never after another request took the run over", async () => {
    const run = makeRun("processing");
    await store.createRun(run);
    const a = (await store.claimStep(run.runId, 1_000))!;
    expect(await store.renewStep(run.runId, randomUUID(), 60_000)).toBe(false);
    expect(await store.renewStep(run.runId, a, 60_000)).toBe(true);
    expect(await store.claimStep(run.runId, 60_000)).toBeNull(); // renewed: still held
    await expire(run.runId);
    const b = (await store.claimStep(run.runId, 60_000))!;
    expect(b).not.toBe(a);
    expect(await store.renewStep(run.runId, a, 60_000)).toBe(false); // A can't take it back
    await store.releaseStep(run.runId, a); // nor free B's lock
    expect((await lockRow(run.runId)).stepLockToken).toBe(b);
  });

  it("renews automatically while a step runs longer than its lease", async () => {
    const run = makeRun("processing");
    await store.createRun(run);
    const lease = 600;
    const lock = (await store.claimStep(run.runId, lease))!;
    await store.runWithLock(run.runId, lock, lease, () => new Promise((r) => setTimeout(r, 1_500)));
    expect(await store.claimStep(run.runId, 60_000)).toBeNull(); // never expired meanwhile
  });

  it("rejects every write of a stale holder after another took over (run, evidence, off-topic)", async () => {
    const run = makeRun("processing");
    await store.createRun(run);
    await store.saveEvidence(run.runId, {
      [`c1-e1`]: { text: "newer", organisation: "o", url: "https://x" },
    });
    const stale = (await store.claimStep(run.runId, 60_000))!;
    await expire(run.runId);
    const fresh = (await store.claimStep(run.runId, 60_000))!;

    await store.runWithLock(run.runId, stale, 60_000, async () => {
      expect(await store.stepInterrupted(run.runId)).toMatch(/lost its hold/);
      run.stageDetail = "stale result";
      expect(await store.saveRun(run)).toBe(false);
      await expect(
        store.saveEvidence(run.runId, {
          [`c1-e1`]: { text: "stale", organisation: "o", url: "https://x" },
        }),
      ).rejects.toBeInstanceOf(store.LockLostError);
      await expect(
        store.saveOffTopic(run.runId, [
          { url: "https://x", title: "t", publisher: "p", publishedAt: null },
        ]),
      ).rejects.toBeInstanceOf(store.LockLostError);
    });
    const row = await lockRow(run.runId);
    expect((row.evidence as Record<string, { text: string }>)["c1-e1"]!.text).toBe("newer");
    expect(row.offTopic).toEqual([]);
    expect((await store.getRun(run.runId))?.stageDetail).not.toBe("stale result");

    await store.runWithLock(run.runId, fresh, 60_000, async () => {
      expect(await store.stepInterrupted(run.runId)).toBeNull();
      expect(await store.saveRun(run)).toBe(true);
    });
  });
});

describe.skipIf(!hasDb)("stepOnce / driveRun (PostgreSQL)", () => {
  it("lets two workers drive the same run without ever running a step twice at once", async () => {
    const run = makeRun("processing");
    await store.createRun(run);
    const far = Date.now() + 60_000;
    const results = await Promise.all([
      driveRun(run.runId, env, far),
      driveRun(run.runId, env, far),
    ]);
    expect(probe.maxRunning).toBe(1);
    expect(results.map((r) => r.status)).toContain("busy");
    // Drive to the end (the other worker may have stopped early on "busy").
    await driveRun(run.runId, env, far);
    const done = await store.getRun(run.runId);
    expect(done?.stage).toBe("completed");
    expect(done?.counts.processed).toBe(probe.stepsToFinish); // no step repeated or lost
  });

  it("treats a duplicate delivery of the same step as busy", async () => {
    const run = makeRun("processing");
    await store.createRun(run);
    probe.stepMs = 100;
    const [a, b] = await Promise.all([stepOnce(run.runId, env), stepOnce(run.runId, env)]);
    expect([a.status, b.status].sort()).toEqual(["busy", "done"]);
    expect(probe.calls).toBe(1);
    expect((await store.getRun(run.runId))?.counts.processed).toBe(1);
  });

  it("continues a run whose previous holder crashed, from its last saved checkpoint", async () => {
    const run = makeRun("processing");
    run.counts.processed = 1; // one step was saved before the crash
    await store.createRun(run);
    await store.claimStep(run.runId, 60_000); // the crashed holder never releases…
    expect((await stepOnce(run.runId, env)).status).toBe("busy");
    await expire(run.runId); // …until its lease runs out
    await driveRun(run.runId, env, Date.now() + 60_000);
    const done = await store.getRun(run.runId);
    expect(done?.stage).toBe("completed");
    expect(probe.calls).toBe(2); // only the two unfinished steps
  });

  it("stops at a cancellation: the running step's result is discarded and no step follows", async () => {
    const run = makeRun("processing");
    await store.createRun(run);
    probe.stepMs = 150;
    probe.stepsToFinish = 10;
    const driving = driveRun(run.runId, env, Date.now() + 60_000);
    await new Promise((r) => setTimeout(r, 50));
    const current = (await store.getRun(run.runId))!;
    expect(cancelRun(current, "Editor")).toBeNull();
    expect(await store.saveRun(current)).toBe(true); // what the cancel route does (no lock)
    const result = await driving;
    expect(
      result.status === "discarded" ||
        (result.status === "done" && result.run.stage === "cancelled"),
    ).toBe(true);
    expect(probe.calls).toBeLessThanOrEqual(2);
    expect((await store.getRun(run.runId))?.stage).toBe("cancelled");
  });

  it("starts no new step after its time is up, leaving the run for the next tick", async () => {
    const run = makeRun("processing");
    await store.createRun(run);
    const result = await driveRun(run.runId, env, Date.now()); // time already up
    expect(result.status).toBe("done");
    expect(probe.calls).toBe(1); // the step it started completed
    expect((await store.getRun(run.runId))?.stage).toBe("processing");
    expect((await lockRow(run.runId)).stepLockToken).toBeNull(); // released for the next tick
  });
});
