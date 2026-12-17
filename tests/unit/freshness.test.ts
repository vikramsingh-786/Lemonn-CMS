// Freshness: stories since about the previous scheduled run come first (17 Dec 2026: a 16 Dec
// 9:37 am story was drafted by the 17 Dec 8 am run).
import { describe, expect, it } from "vitest";
import { buildDraftQueue } from "@/features/research/draft-score";
import { freshFrom, freshSince, isFresh, previousSlot } from "@/features/research/freshness";
import { byFreshRank } from "@/features/research/rank";
import { verifyOrder } from "@/features/research/verify";
import { candidate } from "./fixtures";

const SCHEDULE = ["08:00", "18:30"];
const ist = (s: string) => Date.parse(`${s}+05:30`);
const windowAt = (end: string) => ({
  start: new Date(ist(end) - 24 * 3_600_000).toISOString(),
  end: new Date(ist(end)).toISOString(),
});

describe("the previous scheduled run", () => {
  it("is last evening's for the morning run, and this morning's for the evening run", () => {
    expect(previousSlot(ist("2026-12-17T08:00:00"), SCHEDULE)).toBe(ist("2026-12-16T18:30:00"));
    expect(previousSlot(ist("2026-12-17T18:30:00"), SCHEDULE)).toBe(ist("2026-12-17T08:00:00"));
  });

  it("isn't the run's own slot when the tick starts it late", () => {
    expect(previousSlot(ist("2026-12-17T08:40:00"), SCHEDULE)).toBe(ist("2026-12-16T18:30:00"));
  });

  it("skips the weekend: Friday evening's for Monday morning", () => {
    expect(previousSlot(ist("2026-12-21T08:00:00"), SCHEDULE)).toBe(ist("2026-12-18T18:30:00"));
  });

  it("is the latest slot for a run started by hand", () => {
    expect(previousSlot(ist("2026-12-16T14:46:00"), SCHEDULE)).toBe(ist("2026-12-16T08:00:00"));
  });
});

describe("where the fresh stories start", () => {
  it("an hour before the previous run (stories feeds list late)", () => {
    expect(freshFrom(windowAt("2026-12-17T08:00:00"), SCHEDULE)).toBe(
      new Date(ist("2026-12-16T17:30:00")).toISOString(),
    );
  });

  it("never before the 24 h window: Monday morning's is all fresh", () => {
    const w = windowAt("2026-12-21T08:00:00");
    expect(freshFrom(w, SCHEDULE)).toBe(w.start);
  });

  it("the last 16 hours without a schedule", () => {
    expect(freshFrom(windowAt("2026-12-17T08:00:00"), [])).toBe(
      new Date(ist("2026-12-16T16:00:00")).toISOString(),
    );
  });

  it("an undated story is never fresh; a run from before freshness orders nothing by time", () => {
    const since = ist("2026-12-16T17:30:00");
    expect(isFresh(null, since)).toBe(false);
    expect(isFresh(new Date(since).toISOString(), since)).toBe(true);
    expect(isFresh("2026-12-16T04:07:00.000Z", since)).toBe(false); // 9:37 am IST
    expect(freshSince({ window: {} })).toBeUndefined();
    expect(isFresh(null, undefined)).toBe(true);
  });
});

const window = { ...windowAt("2026-12-17T08:00:00"), freshFrom: "2026-12-16T12:00:00.000Z" };
const at = (s: string) => new Date(ist(s)).toISOString();

describe("fresh stories first", () => {
  it("verifies every fresh story before older ones, the latest older ones first", () => {
    const old1 = candidate({ id: "old1", rank: 1, publishedAt: at("2026-12-16T09:37:00") });
    const old2 = candidate({ id: "old2", rank: 2, publishedAt: at("2026-12-16T15:00:00") });
    const new1 = candidate({ id: "new1", rank: 3, publishedAt: at("2026-12-16T20:25:00") });
    const new2 = candidate({ id: "new2", rank: 4, publishedAt: at("2026-12-17T06:00:00") });
    const order = verifyOrder({ candidates: [old1, old2, new1, new2], window }, 12);
    expect(order.map((c) => c.id)).toEqual(["new1", "new2", "old2", "old1"]);
  });

  it("ranks the stories since the previous run first, by score; older ones latest first", () => {
    const since = freshSince({ window });
    const s = (id: string, score: number, publishedAt: string) =>
      candidate({ id, score, publishedAt: at(publishedAt) });
    const list = [
      s("oldBig", 20, "2026-12-16T10:00:00"),
      s("oldLate", 1, "2026-12-16T16:00:00"),
      s("freshLow", 2, "2026-12-17T07:00:00"),
      s("freshHigh", 9, "2026-12-16T19:00:00"),
    ].sort(byFreshRank(since));
    expect(list.map((c) => c.id)).toEqual(["freshHigh", "freshLow", "oldLate", "oldBig"]);
  });

  it("checks a fresh story the screen didn't judge before an older verifiable one", () => {
    const old = candidate({
      id: "old",
      rank: 1,
      verifiable: true,
      publishedAt: at("2026-12-16T10:00:00"),
    });
    const fresh = candidate({ id: "fresh", rank: 2, publishedAt: at("2026-12-16T22:00:00") });
    expect(verifyOrder({ candidates: [old, fresh], window }, 12).map((c) => c.id)).toEqual([
      "fresh",
      "old",
    ]);
  });

  it("drafts fresh stories first, partially verified before older verified ones", () => {
    const verified = (id: string, publishedAt: string) =>
      candidate({ id, status: "verified", verificationScore: 20, publishedAt: at(publishedAt) });
    const oldVerified = verified("oldV", "2026-12-16T09:37:00");
    const freshPartial = candidate({
      id: "freshP",
      status: "partially_verified",
      verificationScore: 5,
      publishedAt: at("2026-12-16T20:00:00"),
    });
    const freshVerified = verified("freshV", "2026-12-16T21:00:00");
    const since = freshSince({ window });
    const q = buildDraftQueue([oldVerified, freshPartial, freshVerified], 5, since);
    expect(q.map((x) => x.candidateId)).toEqual(["freshV", "freshP", "oldV"]);
    // Only as many as the target: an older story fills a place only when fresh ones are too few.
    expect(
      buildDraftQueue([oldVerified, freshPartial, freshVerified], 2, since).map(
        (x) => x.candidateId,
      ),
    ).toEqual(["freshV", "freshP"]);
  });
});

describe("a run started by hand", () => {
  it("is the previous run: the 6:30 pm run after a 12 pm run takes stories from 11 am", () => {
    expect(freshFrom(windowAt("2026-12-17T18:30:00"), SCHEDULE, ist("2026-12-17T12:00:00"))).toBe(
      new Date(ist("2026-12-17T11:00:00")).toISOString(),
    );
  });
});
