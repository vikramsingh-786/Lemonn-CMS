import { describe, expect, it } from "vitest";
import { runsLeftThisMonth, tavilyShare } from "@/features/research/tavily-budget";

// IST noon on a date.
const at = (day: string) => new Date(`${day}T12:00:00+05:30`);

describe("runsLeftThisMonth", () => {
  it("counts the weekdays left in the month (today included) times the runs a day", () => {
    // Tue 8 Dec 2026: 8-11, 14-18, 21-25, 28-31 = 18 weekdays.
    expect(runsLeftThisMonth(at("2026-12-08"), ["08:30", "16:00"])).toBe(36);
    expect(runsLeftThisMonth(at("2026-12-08"), ["08:30"])).toBe(18);
  });

  it("is at least one run: the last day of the month, a weekend, or no schedule", () => {
    expect(runsLeftThisMonth(at("2026-12-31"), ["08:30"])).toBe(1); // Thursday
    expect(runsLeftThisMonth(at("2027-01-31"), ["08:30"])).toBe(1); // a Sunday: none left
    expect(runsLeftThisMonth(at("2026-12-28"), [])).toBe(4); // manual runs: one a weekday
  });

  it("uses the IST date, not the UTC one", () => {
    // 1 Jan 2027 00:30 IST is still 31 Dec in UTC.
    expect(runsLeftThisMonth(new Date("2027-01-01T00:30:00+05:30"), ["08:30"])).toBe(21);
  });
});

describe("tavilyShare", () => {
  it("splits what is left of the month evenly over the runs to come", () => {
    expect(tavilyShare(1000, 400, 36)).toBe(16);
    expect(tavilyShare(1000, 0, 44)).toBe(22);
  });

  it("is zero once the month's budget is spent", () => {
    expect(tavilyShare(1000, 1000, 10)).toBe(0);
    expect(tavilyShare(1000, 1200, 10)).toBe(0);
  });
});
