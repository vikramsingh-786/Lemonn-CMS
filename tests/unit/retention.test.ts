// Automatic cleanup of old runs and the run-poll version check. The pure parts run everywhere; the
// cleanup itself runs against the QA database (TEST_DATABASE_URL) and is skipped without one.
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { hasDb } from "./qa-db";

const store = await import("@/features/research/run-store");
const { cleanupOldRuns, cleanupDueAfter, istDay } = await import("@/features/research/retention");
const { newRun } = await import("@/features/research/discovery");
const { DEFAULT_SOURCES } = await import("@/features/dashboard/data");
const { db } = await import("@/lib/db");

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

describe("cleanup cadence", () => {
  const ist = (s: string) => new Date(`${s}+05:30`);
  it("runs the first time, then again 3 IST days after the last cleanup", () => {
    const now = ist("2026-12-13T08:00:00").getTime();
    expect(cleanupDueAfter(null, now)).toBe(true);
    expect(cleanupDueAfter(ist("2026-12-10T08:00:00"), now)).toBe(true);
    expect(cleanupDueAfter(ist("2026-12-10T23:59:00"), now)).toBe(true);
    expect(cleanupDueAfter(ist("2026-12-11T00:10:00"), now)).toBe(false);
    expect(cleanupDueAfter(ist("2026-12-13T08:00:00"), now)).toBe(false);
  });

  it("counts days in IST, not UTC", () => {
    // 01:00 IST on 13 Dec is still 12 Dec in UTC.
    expect(istDay(ist("2026-12-13T01:00:00").getTime())).toBe("2026-12-13");
  });
});

describe.skipIf(!hasDb)("cleanupOldRuns (PostgreSQL)", () => {
  beforeEach(async () => {
    await db().workerTick.deleteMany({ where: { id: "cleanup" } });
  });

  // Far in the future, so the QA database's other runs only ever count as "older".
  const at = (s: string) => new Date(`${s}+05:30`);
  const make = async (createdAt: Date, stage: string, updatedAt?: Date) => {
    const run = newRun(DEFAULT_SOURCES.slice(0, 1), { start: "", end: "" }, "Test");
    run.stage = stage as typeof run.stage;
    runIds.push(run.runId);
    await store.createRun(run);
    await db()
      .$executeRaw`UPDATE "ResearchRun" SET "createdAt" = ${createdAt}, "updatedAt" = ${updatedAt ?? createdAt} WHERE "id" = ${run.runId}::uuid`;
    return run.runId;
  };

  it("deletes runs before the previous run day, every 3 days, and keeps usage records", async () => {
    const now = at("2031-01-13T08:00:00").getTime();
    const d9 = await make(at("2031-01-09T09:00:00"), "completed");
    const d10 = await make(at("2031-01-10T09:00:00"), "completed");
    const d11 = await make(at("2031-01-11T16:00:00"), "failed");
    const d12a = await make(at("2031-01-12T09:00:00"), "completed");
    const d12b = await make(at("2031-01-12T16:00:00"), "completed");
    // Started on the 10th but still stepping: never deleted while it is going.
    const going = await make(at("2031-01-10T18:00:00"), "verifying", new Date(now - 60_000));
    const op = {
      key: randomUUID(),
      runId: d9,
      passId: "p",
      stage: "verify",
      provider: "tavily",
      inputHash: "h",
      status: "completed",
      attempts: 3,
      result: { ok: true },
      createdAt: at("2031-01-09T09:05:00"),
    };
    await db().operationResult.create({ data: op });

    const result = await cleanupOldRuns(now);
    expect(result).toMatchObject({ ran: true, keptFrom: "2031-01-12" });
    const left = new Set(
      (
        await db().researchRun.findMany({ where: { id: { in: runIds } }, select: { id: true } })
      ).map((r) => r.id),
    );
    expect([d9, d10, d11].some((id) => left.has(id))).toBe(false);
    expect([d12a, d12b, going].every((id) => left.has(id))).toBe(true);
    // The paid call still counts (usage card, Tavily budget), without its run or saved result.
    const kept = await db().operationResult.findUnique({ where: { key: op.key } });
    expect(kept).toMatchObject({ runId: null, result: null, attempts: 3 });

    // Same day, and the next two days: not due again.
    expect((await cleanupOldRuns(now)).ran).toBe(false);
    expect((await cleanupOldRuns(at("2031-01-15T08:00:00").getTime())).ran).toBe(false);
    await db().operationResult.delete({ where: { key: op.key } });
  });

  it("on a Monday keeps Friday's runs (the most recent earlier day with runs)", async () => {
    const now = at("2031-01-20T08:00:00").getTime(); // Monday
    const thu = await make(at("2031-01-16T09:00:00"), "completed");
    const fri = await make(at("2031-01-17T09:00:00"), "completed");
    expect(await cleanupOldRuns(now)).toMatchObject({ ran: true, keptFrom: "2031-01-17" });
    expect(await store.getRun(thu)).toBeUndefined();
    expect((await store.getRun(fri))?.runId).toBe(fri);
  });

  it("deletes old runs whatever their articles' state (drafts, in editing, approved, sent)", async () => {
    const now = at("2031-02-20T08:00:00").getTime();
    const article = (runId: string, status: string, extra: object = {}) =>
      db().article.create({
        data: {
          runId,
          candidateId: randomUUID(),
          status,
          headline: "H",
          summary: "S",
          body: "B",
          seoTitle: "T",
          seoDescription: "D",
          category: "Markets",
          tags: [],
          checks: [],
          ...extra,
        },
      });
    const editing = await make(at("2031-02-12T09:00:00"), "completed");
    await article(editing, "draft");
    const approved = await make(at("2031-02-12T10:00:00"), "completed");
    await article(approved, "ready");
    // Sent as it is now: nothing left to do, so the run goes.
    const sent = await make(at("2031-02-12T11:00:00"), "completed");
    const sentArticle = await article(sent, "ready", { wpPostId: 7, version: 2 });
    await db().articleEvent.create({
      data: { articleId: sentArticle.id, kind: "sent", version: 2 },
    });
    const rejected = await make(at("2031-02-12T12:00:00"), "completed");
    await article(rejected, "rejected");
    const stale = await make(at("2031-02-01T09:00:00"), "completed");
    await article(stale, "draft");
    await make(at("2031-02-19T09:00:00"), "completed");

    await cleanupOldRuns(now);
    // Until 21 Dec 2026 a run with a draft or an unsent approved article was kept 14 days.
    expect(await store.getRun(editing)).toBeUndefined();
    expect(await store.getRun(approved)).toBeUndefined();
    expect(await store.getRun(sent)).toBeUndefined();
    expect(await store.getRun(rejected)).toBeUndefined();
    expect(await store.getRun(stale)).toBeUndefined();
  });
});
