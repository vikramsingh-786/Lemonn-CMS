// The cron tick route: authentication, driver mode, and what it drives. Pipeline and store mocked.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/features/research/pipeline", () => ({
  driveRun: vi.fn(async () => ({ status: "done", run: { stage: "processing" } })),
}));
vi.mock("@/features/research/run-store", () => ({
  activeRunId: vi.fn(async () => null),
  FINISHED_STAGES: ["completed", "failed", "cancelled"],
}));
let dbDown: string | null = null;
vi.mock("@/lib/db-errors", () => ({
  databaseReachable: vi.fn(async () => (dbDown ? { ok: false, reason: dbDown } : { ok: true })),
}));
vi.mock("@/features/articles/websub", () => ({ pingWebSub: vi.fn(async () => false) }));
vi.mock("@/features/articles/autopilot", () => ({
  autopilotStep: vi.fn(async () => ({ status: "off", actions: [] })),
}));
vi.mock("@/features/research/official-index", () => ({
  pollOfficialFeeds: vi.fn(async () => []),
}));
vi.mock("@/features/research/schedule", () => ({ scheduledTick: vi.fn(async () => null) }));
vi.mock("@/features/research/background", () => ({ recordTick: vi.fn(async () => {}) }));
vi.mock("@/features/research/retention", () => ({
  cleanupOldRuns: vi.fn(async () => ({ ran: false, runs: 0, keptFrom: null, operations: 0 })),
}));

const { GET } = await import("@/app/api/research/tick/route");
const pipeline = await import("@/features/research/pipeline");
const store = await import("@/features/research/run-store");
const feeds = await import("@/features/research/official-index");
const schedule = await import("@/features/research/schedule");
const background = await import("@/features/research/background");
const retention = await import("@/features/research/retention");

const SECRET = "abcdefghijklmnop1234";
const call = (auth?: string) =>
  GET(new Request("http://x/api/research/tick", auth ? { headers: { authorization: auth } } : {}));

beforeEach(() => {
  dbDown = null;
  vi.clearAllMocks();
  vi.stubEnv("CRON_SECRET", SECRET);
  vi.stubEnv("RESEARCH_DRIVER", "worker");
});
afterEach(() => vi.unstubAllEnvs());

describe("GET /api/research/tick", () => {
  it("leaves the rest of the tick to the autopilot only with no run in progress", async () => {
    const autopilot = await import("@/features/articles/autopilot");
    await call(`Bearer ${SECRET}`);
    expect(autopilot.autopilotStep).toHaveBeenCalledTimes(1);
    vi.mocked(store.activeRunId).mockResolvedValueOnce("r1");
    const body = await (await call(`Bearer ${SECRET}`)).json();
    expect(body.autopilot).toBeUndefined(); // the run is still processing
    expect(autopilot.autopilotStep).toHaveBeenCalledTimes(1);
    vi.mocked(store.activeRunId).mockResolvedValueOnce("r1");
    vi.mocked(pipeline.driveRun).mockResolvedValueOnce({
      status: "done",
      run: { stage: "completed" },
    } as never);
    expect((await (await call(`Bearer ${SECRET}`)).json()).autopilot).toEqual({
      status: "off",
      actions: [],
    });
  });

  it("polls the official feeds only for an authenticated tick, in either driver mode", async () => {
    await call();
    expect(feeds.pollOfficialFeeds).not.toHaveBeenCalled();
    expect(background.recordTick).not.toHaveBeenCalled();
    vi.stubEnv("RESEARCH_DRIVER", "browser");
    await call(`Bearer ${SECRET}`);
    expect(feeds.pollOfficialFeeds).toHaveBeenCalledTimes(1);
    expect(background.recordTick).toHaveBeenCalledTimes(1); // shown on the Runs page
  });

  it("refuses a missing or wrong secret, and refuses everything when CRON_SECRET is unset", async () => {
    expect((await call()).status).toBe(401);
    expect((await call(`Bearer ${SECRET}x`)).status).toBe(401);
    expect((await call(SECRET)).status).toBe(401); // no "Bearer "
    vi.stubEnv("CRON_SECRET", "");
    expect((await call("Bearer ")).status).toBe(401);
    expect(pipeline.driveRun).not.toHaveBeenCalled();
  });

  it("does nothing in browser mode (the default)", async () => {
    vi.stubEnv("RESEARCH_DRIVER", "");
    const res = await call(`Bearer ${SECRET}`);
    expect(await res.json()).toEqual({
      status: "browser_driver",
      autopilot: { status: "off", actions: [] },
    });
    expect(store.activeRunId).not.toHaveBeenCalled();
  });

  it("is idle without a run in progress, and drives the active run otherwise", async () => {
    expect(await (await call(`Bearer ${SECRET}`)).json()).toEqual({
      status: "idle",
      autopilot: { status: "off", actions: [] },
    });
    vi.mocked(store.activeRunId).mockResolvedValueOnce("run-1");
    const body = await (await call(`Bearer ${SECRET}`)).json();
    expect(body).toEqual({ runId: "run-1", status: "done", stage: "processing" });
    const [runId, , startBefore] = vi.mocked(pipeline.driveRun).mock.calls[0]!;
    expect(runId).toBe("run-1");
    expect(startBefore).toBeLessThanOrEqual(Date.now() + 120_000);
  });

  it("with no run going, starts (or resumes) the scheduled run and drives it", async () => {
    vi.mocked(schedule.scheduledTick).mockResolvedValueOnce({ action: "started", runId: "run-2" });
    const body = await (await call(`Bearer ${SECRET}`)).json();
    expect(body).toEqual({
      runId: "run-2",
      status: "done",
      stage: "processing",
      scheduled: "started",
    });
    expect(vi.mocked(pipeline.driveRun).mock.calls[0]![0]).toBe("run-2");
  });

  it("checks for the 3-day cleanup on every authenticated tick, and survives it failing", async () => {
    await call();
    expect(retention.cleanupOldRuns).not.toHaveBeenCalled();
    vi.mocked(retention.cleanupOldRuns).mockRejectedValueOnce(new Error("db down"));
    vi.mocked(schedule.scheduledTick).mockResolvedValueOnce({ action: "started", runId: "run-3" });
    const body = await (await call(`Bearer ${SECRET}`)).json();
    expect(retention.cleanupOldRuns).toHaveBeenCalledTimes(1);
    expect(body).toMatchObject({ runId: "run-3", scheduled: "started" });
  });

  it("never starts a scheduled run over one that is going, and survives a failing schedule", async () => {
    vi.mocked(store.activeRunId).mockResolvedValueOnce("run-1");
    await call(`Bearer ${SECRET}`);
    expect(schedule.scheduledTick).not.toHaveBeenCalled();
    vi.mocked(schedule.scheduledTick).mockRejectedValueOnce(new Error("db down"));
    expect(await (await call(`Bearer ${SECRET}`)).json()).toEqual({
      status: "idle",
      autopilot: { status: "off", actions: [] },
    });
  });
});

describe("with the database down", () => {
  it("answers 200 'database unavailable' (so cron-job.org keeps the job) and does nothing", async () => {
    dbDown = "Your account or project has exceeded the quota.";
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await call(`Bearer ${SECRET}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      status: "database unavailable",
      reason: "Your account or project has exceeded the quota.",
    });
    expect(background.recordTick).not.toHaveBeenCalled();
    expect(feeds.pollOfficialFeeds).not.toHaveBeenCalled();
    expect(pipeline.driveRun).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});
