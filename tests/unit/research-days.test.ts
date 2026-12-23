import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { parseDays, workerEnv } = await import("@/lib/env");
const { dueSlot } = await import("@/features/research/schedule");

describe("RESEARCH_DAYS", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("reads all, weekdays, ranges and lists", () => {
    expect(parseDays("all")).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(parseDays("mon-fri")).toEqual([1, 2, 3, 4, 5]);
    expect(parseDays("Mon-Sat")).toEqual([1, 2, 3, 4, 5, 6]);
    expect(parseDays("mon, wed, saturday")).toEqual([1, 3, 6]);
    expect(parseDays("fri-mon")).toEqual([0, 1, 5, 6]);
    expect(parseDays("someday")).toEqual([]);
  });

  it("runs every day by default, and a bad value is refused", () => {
    vi.stubEnv("RESEARCH_DAYS", "");
    expect(workerEnv().RESEARCH_DAYS).toEqual([0, 1, 2, 3, 4, 5, 6]);
    vi.stubEnv("RESEARCH_DAYS", "mon-fri");
    expect(workerEnv().RESEARCH_DAYS).toEqual([1, 2, 3, 4, 5]);
    vi.stubEnv("RESEARCH_DAYS", "funday");
    expect(() => workerEnv()).toThrow(/RESEARCH_DAYS must be days/);
  });

  it("makes Saturday's 08:00 slot due when the weekend is on", () => {
    const saturday = new Date("2026-12-26T08:02:00+05:30");
    expect(dueSlot(saturday, ["08:00"])).toBeNull(); // the pure default: weekdays
    expect(dueSlot(saturday, ["08:00"], [0, 1, 2, 3, 4, 5, 6])).toBe("2026-12-26 08:00");
  });
});
