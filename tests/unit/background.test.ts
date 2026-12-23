// The Runs page's background card and API usage, against the QA database.
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hasDb } from "./qa-db";

const store = await import("@/features/research/run-store");
const { newRun } = await import("@/features/research/discovery");
const { DEFAULT_SOURCES } = await import("@/features/dashboard/data");
const { recordTick, backgroundStatus, apiUsage, inTriggerHours } =
  await import("@/features/research/background");
const { db } = await import("@/lib/db");

const MIN = 60_000;
const runIds: string[] = [];

beforeEach(async () => {
  if (!hasDb) return;
  await db().workerTick.deleteMany({});
  await db().scheduledRun.deleteMany({});
});
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => {
  if (!hasDb) return;
  await db().workerTick.deleteMany({});
  await db().researchRun.deleteMany({ where: { id: { in: runIds } } }); // cascades to operations
});

describe.skipIf(!hasDb)("background status and API usage (PostgreSQL)", () => {
  it("shows the schedule and warns when the trigger has stopped calling", async () => {
    vi.stubEnv("RESEARCH_DRIVER", "worker");
    vi.stubEnv("RESEARCH_SCHEDULE", "08:30,16:00");
    const now = new Date("2026-12-04T10:00:00+05:30");
    // Never called yet: stale.
    expect(await backgroundStatus(now)).toMatchObject({
      worker: true,
      schedule: ["08:30", "16:00"],
      next: { time: "16:00", day: "today" },
      lastTickAt: null,
      tickStale: true,
    });
    await recordTick(new Date(now.getTime() - 5 * MIN));
    expect((await backgroundStatus(now)).tickStale).toBe(false);
    await recordTick(new Date(now.getTime() - 20 * MIN));
    expect(await backgroundStatus(now)).toMatchObject({ tickStale: true, offHours: false });
    // Night and the first minutes of the day: no call expected, so no warning.
    for (const t of ["2026-12-04T01:00:00", "2026-12-04T08:10:00"])
      expect(await backgroundStatus(new Date(`${t}+05:30`))).toMatchObject({
        tickStale: false,
        offHours: !t.endsWith("08:10:00"),
      });
    // A Saturday: off hours only when the weekend isn't a run day.
    const saturday = new Date("2026-12-05T10:00:00+05:30");
    expect(await backgroundStatus(saturday)).toMatchObject({ offHours: false });
    vi.stubEnv("RESEARCH_DAYS", "mon-fri");
    expect(await backgroundStatus(saturday)).toMatchObject({ tickStale: false, offHours: true });
  });

  it("knows the trigger's hours: weekdays 08:00 to 20:55 IST", () => {
    const at = (t: string) => new Date(`${t}+05:30`).getTime();
    expect(inTriggerHours(at("2026-12-09T08:00:00"))).toBe(true); // Wednesday
    expect(inTriggerHours(at("2026-12-09T20:59:00"))).toBe(true);
    expect(inTriggerHours(at("2026-12-09T21:00:00"))).toBe(false);
    expect(inTriggerHours(at("2026-12-09T07:59:00"))).toBe(false);
    expect(inTriggerHours(at("2026-12-12T12:00:00"))).toBe(false); // Saturday, by default
    expect(inTriggerHours(at("2026-12-12T12:00:00"), [0, 1, 2, 3, 4, 5, 6])).toBe(true);
  });

  it("never warns about the trigger in browser mode", async () => {
    vi.stubEnv("RESEARCH_DRIVER", "browser");
    expect(await backgroundStatus()).toMatchObject({
      worker: false,
      tickStale: false,
      offHours: false,
      next: null,
    });
  });

  it("counts paid calls (attempts) by provider for today, 7 and 30 days, and by step", async () => {
    vi.stubEnv("API_USAGE_FROM", "2020-01-01");
    const run = newRun(DEFAULT_SOURCES.slice(0, 1), { start: "", end: "" }, "Test");
    run.stage = "completed";
    runIds.push(run.runId);
    await store.createRun(run);
    const now = new Date();
    const op = (provider: string, stage: string, attempts: number, daysAgo: number) => ({
      key: randomUUID(),
      runId: run.runId,
      passId: "p",
      stage,
      provider,
      inputHash: "h",
      status: "completed",
      attempts,
      createdAt: new Date(now.getTime() - daysAgo * 24 * 60 * MIN),
    });
    const before = await apiUsage(now);
    await db().operationResult.createMany({
      data: [
        op("tavily", "verify", 3, 0),
        op("gemini", "verify", 2, 0),
        op("gemini", "draft", 1, 3),
        op("tavily", "discover", 4, 20),
        op("tavily", "verify", 9, 40), // older than 30 days: not counted
        op("gemini", "image", 1, 0), // a banner picture: its own row, not a Gemini call
      ],
    });
    const after = await apiUsage(now);
    const added = (p: "tavily" | "gemini", w: "today" | "week" | "month") =>
      after.totals[p][w] - before.totals[p][w];
    expect([added("tavily", "today"), added("tavily", "week"), added("tavily", "month")]).toEqual([
      3, 3, 7,
    ]);
    expect([added("gemini", "today"), added("gemini", "week"), added("gemini", "month")]).toEqual([
      2, 3, 3,
    ]);
    expect(after.totals.images.today - before.totals.images.today).toBe(1);
    expect(after.tavilyMonth.used).toBeGreaterThanOrEqual(3);
    // In pipeline order, "Fix with AI" last (other test files may leave fix calls in the QA database).
    expect(after.byStage.map((s) => s.stage)).toEqual(
      ["discover", "rank", "verify", "draft", "fix"].filter((s) =>
        after.byStage.some((x) => x.stage === s),
      ),
    );
  });

  it("adds up money spent: Tavily per search, Gemini per call's cost or tokens, pictures", async () => {
    vi.stubEnv("GEMINI_MODEL_REASONING", "gemini-3.8-flash");
    vi.stubEnv("API_USAGE_FROM", "2020-01-01");
    const run = newRun(DEFAULT_SOURCES.slice(0, 1), { start: "", end: "" }, "Test");
    run.stage = "completed";
    runIds.push(run.runId);
    await store.createRun(run);
    const now = new Date("2026-12-10T12:00:00+05:30");
    const op = (
      provider: string,
      stage: string,
      attempts: number,
      daysAgo: number,
      usage?: Record<string, number>,
    ) => ({
      key: randomUUID(),
      runId: run.runId,
      passId: "p",
      stage,
      provider,
      inputHash: "h",
      status: "completed",
      attempts,
      createdAt: new Date(now.getTime() - daysAgo * 24 * 60 * MIN),
      ...(usage && { usage }),
    });
    const before = await apiUsage(now);
    await db().operationResult.createMany({
      data: [
        op("tavily", "verify", 4, 0), // 4 × $30/4000 = $0.03
        op("gemini", "verify", 1, 0, { promptTokenCount: 10, costMicroUsd: 2_000 }), // $0.002
        // Recorded before costs were: 1M prompt tokens at the reasoning model's $0.75.
        op("gemini", "draft", 1, 3, { promptTokenCount: 1_000_000, thoughtsTokenCount: 0 }),
        op("gemini", "image", 1, 0, { costMicroUsd: 34_000 }), // $0.034
      ],
    });
    const after = await apiUsage(now);
    const added = (p: "tavily" | "gemini" | "images", w: "today" | "week" | "month") =>
      after.spendUsd[p][w] - before.spendUsd[p][w];
    expect(added("tavily", "today")).toBeCloseTo(0.03);
    expect(added("gemini", "today")).toBeCloseTo(0.002);
    expect(added("gemini", "week")).toBeCloseTo(0.752);
    expect(added("images", "month")).toBeCloseTo(0.034);
    expect(after.usdInr).toBe(96);
  });

  it("counts nothing from before API_USAGE_FROM (calls made with earlier API keys)", async () => {
    const run = newRun(DEFAULT_SOURCES.slice(0, 1), { start: "", end: "" }, "Test");
    run.stage = "completed";
    runIds.push(run.runId);
    await store.createRun(run);
    const now = new Date("2026-12-12T12:00:00+05:30");
    const op = (createdAt: string) => ({
      key: randomUUID(),
      runId: run.runId,
      passId: "p",
      stage: "verify",
      provider: "tavily",
      inputHash: "h",
      status: "completed",
      attempts: 10,
      createdAt: new Date(createdAt),
    });
    vi.stubEnv("API_USAGE_FROM", "2026-12-10");
    const before = await apiUsage(now);
    await db().operationResult.createMany({
      data: [op("2026-12-09T23:59:00+05:30"), op("2026-12-10T08:30:00+05:30")],
    });
    const after = await apiUsage(now);
    expect(after.totals.tavily.month - before.totals.tavily.month).toBe(10);
    expect(after.totals.tavily.week - before.totals.tavily.week).toBe(10);
    expect(after.spendUsd.tavily.month - before.spendUsd.tavily.month).toBeCloseTo(0.075);
    expect(after.from).toBe("2026-12-10");
  });
});
