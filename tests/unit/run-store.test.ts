// Integration test against the QA database (TEST_DATABASE_URL, see tests/setup); skipped without one.
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import type { ResearchRun } from "@/features/research/types";
import { candidate } from "./fixtures";

import { hasDb } from "./qa-db";

const store = await import("@/features/research/run-store");
const { db } = await import("@/lib/db");
const ids: string[] = [];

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
    counts: {} as ResearchRun["counts"],
    candidates: [candidate({ status: "verified" })],
    drafts: [],
    warnings: [],
    errorCounts: {},
    timings: [],
    shortfallReasons: [],
    error: null,
  };
}

afterAll(async () => {
  if (hasDb) await db().researchRun.deleteMany({ where: { id: { in: ids } } });
});

describe.skipIf(!hasDb)("run store (PostgreSQL)", () => {
  it("creates, saves and reloads a run by its Run ID, from any request", async () => {
    const run = makeRun("discovering");
    await store.createRun(run);
    run.stage = "ranking";
    run.candidates[0]!.headline = "updated";
    await store.saveRun(run);
    const loaded = await store.getRun(run.runId);
    expect(loaded?.stage).toBe("ranking");
    expect(loaded?.candidates[0]!.headline).toBe("updated");
    expect(await store.getRun(randomUUID())).toBeUndefined();
    expect(await store.getRun("../etc/passwd")).toBeUndefined();
  });

  it("lets exactly one request hold a run's step, and frees it on release or expiry", async () => {
    const run = makeRun("processing");
    await store.createRun(run);
    const claims = await Promise.all([1, 2, 3].map(() => store.claimStep(run.runId, 60_000)));
    expect(claims.filter(Boolean)).toHaveLength(1);
    const held = claims.find(Boolean)!;
    await store.releaseStep(run.runId, new Date(held.getTime() + 1)); // not the holder's lock: kept
    expect(await store.claimStep(run.runId, 60_000)).toBeNull();
    await store.releaseStep(run.runId, held);
    expect(await store.claimStep(run.runId, 1)).toBeInstanceOf(Date); // expires after 1 ms
    await new Promise((r) => setTimeout(r, 20));
    expect(await store.claimStep(run.runId, 60_000)).toBeInstanceOf(Date);
  });

  it("merges evidence passages saved in parallel and never returns them with the run", async () => {
    const run = makeRun("processing");
    await store.createRun(run);
    await Promise.all(
      ["a", "b", "c"].map((k) =>
        store.saveEvidence(run.runId, { [k]: { text: k, organisation: "o", url: "https://x" } }),
      ),
    );
    expect(Object.keys(await store.loadEvidence(run.runId)).sort()).toEqual(["a", "b", "c"]);
    expect(JSON.stringify(await store.getRun(run.runId))).not.toContain('"evidence":{"a"');
  });

  it("reports an unfinished, recently stepped run as active", async () => {
    const run = makeRun("drafting");
    await store.createRun(run);
    expect(await store.activeRunId()).toBeTruthy();
    run.stage = "completed";
    await store.saveRun(run);
  });

  it("keeps a cancelled run cancelled: a step finishing later can't overwrite it, and it doesn't block a new run", async () => {
    const run = makeRun("processing");
    await store.createRun(run);
    const stepCopy = structuredClone(run); // what a step still running holds in memory
    run.stage = "cancelled";
    await store.saveRun(run);
    stepCopy.candidates[0]!.headline = "late step result";
    await store.saveRun(stepCopy); // the step finishes after the cancel
    const loaded = await store.getRun(run.runId);
    expect(loaded?.stage).toBe("cancelled");
    expect(loaded?.candidates[0]!.headline).not.toBe("late step result");
    expect(await store.activeRunId()).not.toBe(run.runId);
  });

  it("reports the most recent run as the latest", async () => {
    const older = makeRun("completed");
    await store.createRun(older);
    const newer = makeRun("completed");
    await store.createRun(newer);
    // Ahead of runs other test files create in parallel.
    await db().researchRun.update({
      where: { id: newer.runId },
      data: { createdAt: new Date(Date.now() + 60 * 60_000) },
    });
    expect(await store.latestRunId()).toBe(newer.runId);
  });

  it("treats a run cancelled by hand in the database (stage column only) as cancelled", async () => {
    const run = makeRun("processing");
    await store.createRun(run);
    await db().researchRun.update({ where: { id: run.runId }, data: { stage: "cancelled" } });
    expect((await store.getRun(run.runId))?.stage).toBe("cancelled");
  });

  it("saves a resumed run over its cancellation once, and deletes a run with its articles", async () => {
    const run = makeRun("cancelled");
    await store.createRun(run);
    run.stage = "processing";
    // Other test runs left unfinished would count as "another run is going".
    await db().researchRun.updateMany({
      where: { id: { not: run.runId }, stage: { notIn: ["completed", "failed", "cancelled"] } },
      data: { stage: "cancelled" },
    });
    const lock = (await store.claimStep(run.runId, 60_000))!;
    expect(await store.saveReopenedRun(run, new Date(lock.getTime() + 1))).toBe("stale"); // lock not held
    expect(await store.saveReopenedRun(run, lock)).toBe("ok");
    expect(await store.saveReopenedRun(run, lock)).toBe("stale"); // already resumed
    await store.releaseStep(run.runId, lock);
    expect((await store.getRun(run.runId))?.stage).toBe("processing");
    await db().article.create({
      data: {
        runId: run.runId,
        candidateId: "c",
        headline: "h",
        summary: "s",
        body: "b",
        seoTitle: "t",
        seoDescription: "d",
        category: "x",
        tags: [],
        checks: [],
      },
    });
    expect(await store.deleteRun(run.runId)).toBe(true);
    expect(await db().article.count({ where: { runId: run.runId } })).toBe(0);
    expect(await store.getRun(run.runId)).toBeUndefined();
    expect(await store.deleteRun(run.runId)).toBe(false);
  });

  it("keeps the off-topic stories outside the run snapshot, replaced on each save", async () => {
    const run = makeRun("discovering");
    await store.createRun(run);
    expect(await store.loadOffTopic(run.runId)).toEqual([]);
    const item = {
      url: "https://www.livemint.com/x",
      title: "t",
      publisher: "Mint",
      publishedAt: null,
    };
    await store.saveOffTopic(run.runId, [item, { ...item, url: "https://www.livemint.com/y" }]);
    await store.saveOffTopic(run.runId, [item]);
    expect(await store.loadOffTopic(run.runId)).toEqual([item]);
    expect(await store.getRun(run.runId)).not.toHaveProperty("offTopic");
    expect(await store.loadOffTopic("not-a-run")).toEqual([]);
  });

  it("returns the owner's account id with the run", async () => {
    const owner = await db().user.create({
      data: { email: `owner-${randomUUID()}@example.test`, name: "Owner", passwordHash: "x" },
    });
    try {
      const run = makeRun("processing");
      await store.createRun(run, owner.id);
      expect((await store.getRun(run.runId))?.startedById).toBe(owner.id);
    } finally {
      await db().user.delete({ where: { id: owner.id } });
    }
  });

  it("stops a run abandoned for 30 minutes for good, but not one with a step still running", async () => {
    const run = makeRun("processing");
    run.candidates.push(candidate({ id: "waiting", status: "queued" }));
    await store.createRun(run);
    const old = new Date(Date.now() - 31 * 60_000);
    await db()
      .$executeRaw`UPDATE "ResearchRun" SET "updatedAt" = ${old}, "stepLockUntil" = ${new Date(Date.now() + 60_000)} WHERE id = ${run.runId}::uuid`;
    expect((await store.getRun(run.runId))?.stage).toBe("processing"); // a step holds it
    await db()
      .$executeRaw`UPDATE "ResearchRun" SET "updatedAt" = ${old}, "stepLockUntil" = NULL WHERE id = ${run.runId}::uuid`;
    expect((await store.getRun(run.runId))?.stage).toBe("cancelled"); // shown stopped…
    expect((await db().researchRun.findUnique({ where: { id: run.runId } }))?.stage).toBe(
      "processing",
    ); // …a read never writes
    const stopped = await store.getRun(run.runId, { stopAbandoned: true });
    expect(stopped?.stage).toBe("cancelled");
    expect(stopped?.stageDetail).toMatch(/no progress for 30 minutes/);
    expect(stopped?.candidates.find((c) => c.id === "waiting")?.status).toBe("not_processed");
    expect((await db().researchRun.findUnique({ where: { id: run.runId } }))?.stage).toBe(
      "cancelled",
    );
    expect(await store.activeRunId()).not.toBe(run.runId);
  });
});
