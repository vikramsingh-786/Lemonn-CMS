// The cron tick route: authentication, driver mode, and what it drives. Pipeline and store mocked.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/features/research/pipeline", () => ({
  driveRun: vi.fn(async () => ({ status: "done", run: { stage: "processing" } })),
}));
vi.mock("@/features/research/run-store", () => ({ activeRunId: vi.fn(async () => null) }));
vi.mock("@/features/research/official-index", () => ({
  pollOfficialFeeds: vi.fn(async () => []),
}));
vi.mock("@/features/research/schedule", () => ({ scheduledTick: vi.fn(async () => null) }));
vi.mock("@/features/research/background", () => ({ recordTick: vi.fn(async () => {}) }));
vi.mock("@/features/research/retention", () => ({
  pruneOldData: vi.fn(async () => ({ operations: 0, offTopic: 0 })),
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
  vi.clearAllMocks();
  vi.stubEnv("CRON_SECRET", SECRET);
  vi.stubEnv("RESEARCH_DRIVER", "worker");
});
afterEach(() => vi.unstubAllEnvs());

describe("GET /api/research/tick", () => {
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
    expect(await res.json()).toEqual({ status: "browser_driver" });
    expect(store.activeRunId).not.toHaveBeenCalled();
  });

  it("is idle without a run in progress, and drives the active run otherwise", async () => {
    expect(await (await call(`Bearer ${SECRET}`)).json()).toEqual({ status: "idle" });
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

  it("prunes old data only when the schedule starts a run, and a failed prune changes nothing", async () => {
    await call(`Bearer ${SECRET}`); // idle
    vi.mocked(schedule.scheduledTick).mockResolvedValueOnce({ action: "resumed", runId: "run-2" });
    await call(`Bearer ${SECRET}`);
    expect(retention.pruneOldData).not.toHaveBeenCalled();
    vi.mocked(schedule.scheduledTick).mockResolvedValueOnce({ action: "started", runId: "run-3" });
    vi.mocked(retention.pruneOldData).mockRejectedValueOnce(new Error("db down"));
    const body = await (await call(`Bearer ${SECRET}`)).json();
    expect(retention.pruneOldData).toHaveBeenCalledTimes(1);
    expect(body).toMatchObject({ runId: "run-3", scheduled: "started" });
  });

  it("never starts a scheduled run over one that is going, and survives a failing schedule", async () => {
    vi.mocked(store.activeRunId).mockResolvedValueOnce("run-1");
    await call(`Bearer ${SECRET}`);
    expect(schedule.scheduledTick).not.toHaveBeenCalled();
    vi.mocked(schedule.scheduledTick).mockRejectedValueOnce(new Error("db down"));
    expect(await (await call(`Bearer ${SECRET}`)).json()).toEqual({ status: "idle" });
  });
});
