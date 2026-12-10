import { describe, expect, it } from "vitest";
import { billingMonth, runsLeftThisMonth, tavilyShare } from "@/features/research/tavily-budget";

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

describe("billingMonth", () => {
  it("runs from the day the plan started to the same day next month", () => {
    expect(billingMonth(at("2026-12-11"), "2026-12-10")).toEqual({
      start: "2026-12-10",
      end: "2027-01-10",
    });
    // Before the 10th: the month that started on the 10th of last month.
    expect(billingMonth(at("2027-01-09"), "2026-12-10")).toEqual({
      start: "2026-12-10",
      end: "2027-01-10",
    });
    expect(billingMonth(at("2027-01-10"), "2026-12-10")).toEqual({
      start: "2027-01-10",
      end: "2027-02-10",
    });
  });

  it("uses a short month's last day for a day it doesn't have", () => {
    expect(billingMonth(at("2027-02-15"), "2027-01-31")).toEqual({
      start: "2027-01-31",
      end: "2027-02-28",
    });
    expect(billingMonth(at("2027-02-28"), "2027-01-31")).toEqual({
      start: "2027-02-28",
      end: "2027-03-31",
    });
  });
});

describe("runsLeftThisMonth until the renewal day", () => {
  it("counts the weekdays from today to the day before renewal", () => {
    // Fri 11 Dec 2026 to Sat 9 Jan 2027: 11, 14-18, 21-25, 28-31, 1, 4-8 = 21 weekdays.
    expect(runsLeftThisMonth(at("2026-12-11"), ["08:30", "16:00"], undefined, "2027-01-10")).toBe(
      42,
    );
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
