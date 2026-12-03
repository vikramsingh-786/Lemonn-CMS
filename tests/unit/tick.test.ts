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

const { GET } = await import("@/app/api/research/tick/route");
const pipeline = await import("@/features/research/pipeline");
const store = await import("@/features/research/run-store");
const feeds = await import("@/features/research/official-index");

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
    vi.stubEnv("RESEARCH_DRIVER", "browser");
    await call(`Bearer ${SECRET}`);
    expect(feeds.pollOfficialFeeds).toHaveBeenCalledTimes(1);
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
});
