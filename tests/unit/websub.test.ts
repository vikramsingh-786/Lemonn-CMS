import { beforeEach, describe, expect, it, vi } from "vitest";

let tick: Date | null;
let sends: { wpStatus: string; wpSentAt: Date }[];
let feed: string | null;

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({
  websubFeedUrl: () => {
    if (feed === "invalid") throw new Error("WEBSUB_FEED_URL must be an https address");
    return feed;
  },
}));
vi.mock("@/lib/db", () => ({
  db: () => ({
    workerTick: {
      findUnique: async () => (tick ? { at: tick } : null),
      upsert: async ({ update }: { update: { at: Date } }) => void (tick = update.at),
    },
    article: {
      count: async ({
        where,
      }: {
        where: { wpStatus: string; wpSentAt: { gt: Date; lte: Date } };
      }) =>
        sends.filter(
          (s) =>
            s.wpStatus === where.wpStatus &&
            s.wpSentAt > where.wpSentAt.gt &&
            s.wpSentAt <= where.wpSentAt.lte,
        ).length,
    },
  }),
}));

const { pingWebSub, WEBSUB_HUB_URL } = await import("@/features/articles/websub");

const now = Date.parse("2026-12-22T12:30:00Z");
const ago = (min: number) => new Date(now - min * 60_000);
const hub = () => vi.fn(async () => new Response(null, { status: 204 }));

beforeEach(() => {
  tick = ago(30);
  sends = [];
  feed = "https://lemonn.co.in/news/feed.xml";
});

describe("WebSub ping", () => {
  it("tells the hub the feed changed a few minutes after a publish, once", async () => {
    sends = [{ wpStatus: "publish", wpSentAt: ago(4) }];
    const fetchFn = hub();
    expect(await pingWebSub(now, fetchFn)).toBe(true);
    expect(fetchFn).toHaveBeenCalledWith(
      WEBSUB_HUB_URL,
      expect.objectContaining({
        method: "POST",
        body: "hub.mode=publish&hub.url=https%3A%2F%2Flemonn.co.in%2Fnews%2Ffeed.xml",
      }),
    );
    expect(await pingWebSub(now + 5 * 60_000, fetchFn)).toBe(false); // nothing new
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("waits while the website's feed may still be cached, and ignores drafts", async () => {
    sends = [
      { wpStatus: "publish", wpSentAt: ago(1) },
      { wpStatus: "draft", wpSentAt: ago(10) },
    ];
    const fetchFn = hub();
    expect(await pingWebSub(now, fetchFn)).toBe(false);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(await pingWebSub(now + 2 * 60_000, fetchFn)).toBe(true); // the publish, now 3 min old
  });

  it("tries again on the next tick when the hub fails", async () => {
    sends = [{ wpStatus: "publish", wpSentAt: ago(4) }];
    const down = vi.fn(async () => new Response("busy", { status: 503 }));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await pingWebSub(now, down)).toBe(false);
    expect(await pingWebSub(now + 5 * 60_000, hub())).toBe(true);
    vi.restoreAllMocks();
  });

  it("never fails the tick when WEBSUB_FEED_URL is invalid", async () => {
    feed = "invalid";
    sends = [{ wpStatus: "publish", wpSentAt: ago(4) }];
    const fetchFn = hub();
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await pingWebSub(now, fetchFn)).toBe(false);
    expect(fetchFn).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it("only marks the start on its first tick, and is off with WEBSUB_FEED_URL=off", async () => {
    tick = null;
    sends = [{ wpStatus: "publish", wpSentAt: ago(60) }];
    const fetchFn = hub();
    expect(await pingWebSub(now, fetchFn)).toBe(false);
    expect(tick).toEqual(ago(2));
    feed = null;
    sends.push({ wpStatus: "publish", wpSentAt: ago(1) });
    expect(await pingWebSub(now + 10 * 60_000, fetchFn)).toBe(false);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
