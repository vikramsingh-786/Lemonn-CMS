import { beforeEach, describe, expect, it, vi } from "vitest";

let row: Date | null;
vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ workerEnv: () => ({ CRON_SECRET: "s".repeat(20) }) }));
vi.mock("@/lib/db", () => ({
  db: () => ({
    // INSERT … ON CONFLICT DO UPDATE … WHERE at <= now: taken only when no call back is pending.
    $executeRaw: async (_sql: TemplateStringsArray, _id: string, wakes: Date, now: Date) => {
      if (row && row > now) return 0;
      row = wakes;
      return 1;
    },
    workerTick: { upsert: async ({ update }: { update: { at: Date } }) => void (row = update.at) },
  }),
}));
const { scheduleTick, release, MAX_HOPS, MAX_WAIT_MS } =
  await import("@/features/research/continue");

const accepted = () => vi.fn(async () => new Response(null, { status: 202 }));

beforeEach(() => {
  row = null;
});

describe("scheduleTick", () => {
  it("calls the tick back with the wait and the next hop, signed with CRON_SECRET", async () => {
    const fetchFn = accepted();
    expect(await scheduleTick("https://cms.test", 270_000, 2, fetchFn)).toBe(true);
    const [url, init] = vi.mocked(fetchFn).mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe(`https://cms.test/api/research/tick?wait=${MAX_WAIT_MS}&hop=3`);
    expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${"s".repeat(20)}`);
  });

  it("keeps one chain: a second call back while one is pending is not made", async () => {
    const fetchFn = accepted();
    expect(await scheduleTick("https://cms.test", 60_000, 0, fetchFn)).toBe(true);
    expect(await scheduleTick("https://cms.test", 0, 0, fetchFn)).toBe(false); // e.g. a cron tick
    expect(fetchFn).toHaveBeenCalledTimes(1);
    await release(); // the woken call back frees it
    expect(await scheduleTick("https://cms.test", 0, 1, fetchFn)).toBe(true);
  });

  it("stops a runaway chain, and frees the chain when the call back fails", async () => {
    const fetchFn = accepted();
    expect(await scheduleTick("https://cms.test", 0, MAX_HOPS, fetchFn)).toBe(false);
    expect(fetchFn).not.toHaveBeenCalled();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const refused = vi.fn(async () => new Response(null, { status: 401 }));
    expect(await scheduleTick("https://cms.test", 0, 0, refused)).toBe(false);
    expect(row).toEqual(new Date(0)); // freed: the next tick can start a chain
    vi.restoreAllMocks();
  });
});
