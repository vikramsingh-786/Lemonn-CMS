// The night/weekend feeds route: reads the official feeds only, behind CRON_SECRET.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("@/features/research/official-index", () => ({
  pollOfficialFeeds: vi.fn(async () => [{ feed: "nse-announcements", status: "ok", added: 3 }]),
}));
vi.mock("@/features/research/pipeline", () => ({ driveRun: vi.fn() }));
let dbDown = false;
vi.mock("@/lib/db-errors", () => ({
  databaseReachable: vi.fn(async () => (dbDown ? { ok: false, reason: "quota" } : { ok: true })),
}));

const { GET } = await import("@/app/api/research/feeds/route");
const feeds = await import("@/features/research/official-index");
const pipeline = await import("@/features/research/pipeline");

const SECRET = "abcdefghijklmnop1234";
const call = (auth?: string) =>
  GET(new Request("http://x/api/research/feeds", auth ? { headers: { authorization: auth } } : {}));

beforeEach(() => {
  dbDown = false;
  vi.clearAllMocks();
  vi.stubEnv("CRON_SECRET", SECRET);
});
afterEach(() => vi.unstubAllEnvs());

describe("GET /api/research/feeds", () => {
  it("polls the feeds for an authenticated call and never drives a run", async () => {
    const res = await call(`Bearer ${SECRET}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      status: "ok",
      feeds: [{ feed: "nse-announcements", status: "ok", added: 3 }],
    });
    expect(feeds.pollOfficialFeeds).toHaveBeenCalledTimes(1);
    expect(pipeline.driveRun).not.toHaveBeenCalled();
  });

  it("refuses a missing or wrong secret, and everything when CRON_SECRET is unset", async () => {
    expect((await call()).status).toBe(401);
    expect((await call(`Bearer ${SECRET}x`)).status).toBe(401);
    vi.stubEnv("CRON_SECRET", "");
    expect((await call("Bearer ")).status).toBe(401);
    expect(feeds.pollOfficialFeeds).not.toHaveBeenCalled();
  });
});

describe("with the database down", () => {
  it("answers 200 without polling", async () => {
    dbDown = true;
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await call(`Bearer ${SECRET}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "database unavailable", reason: "quota" });
    expect(feeds.pollOfficialFeeds).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});
