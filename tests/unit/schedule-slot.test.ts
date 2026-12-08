// Which scheduled slot is due (IST times, up to an hour late), and the schedule setting itself.
import { afterEach, describe, expect, it, vi } from "vitest";
import { dueSlot, istDay, nextSlot } from "@/features/research/schedule";
import { workerEnv } from "@/lib/env";

const at = (ist: string) => new Date(`${ist}+05:30`);
const TIMES = ["08:30", "12:30", "16:00"];

describe("scheduled slots", () => {
  it("is due from its time until an hour later, then not", () => {
    expect(dueSlot(at("2026-12-04T08:29:00"), TIMES)).toBeNull();
    expect(dueSlot(at("2026-12-04T08:30:00"), TIMES)).toBe("2026-12-04 08:30");
    expect(dueSlot(at("2026-12-04T09:29:00"), TIMES)).toBe("2026-12-04 08:30");
    expect(dueSlot(at("2026-12-04T09:31:00"), TIMES)).toBeNull();
  });

  it("uses the IST day, also just after midnight for a late evening slot", () => {
    // 00:10 IST is still the previous day in UTC.
    expect(istDay(at("2026-12-05T00:10:00"))).toBe("2026-12-05");
    expect(dueSlot(at("2026-12-05T00:10:00"), ["23:45"])).toBe("2026-12-04 23:45");
  });

  it("picks the latest slot when two are within the hour", () => {
    expect(dueSlot(at("2026-12-04T12:40:00"), ["12:00", "12:30"])).toBe("2026-12-04 12:30");
  });

  it("runs Monday to Friday only (IST days)", () => {
    // 5 and 6 Dec 2026 are a Saturday and a Sunday; 7 Dec is a Monday.
    expect(dueSlot(at("2026-12-05T08:30:00"), TIMES)).toBeNull();
    expect(dueSlot(at("2026-12-06T16:10:00"), TIMES)).toBeNull();
    expect(dueSlot(at("2026-12-07T08:40:00"), TIMES)).toBe("2026-12-07 08:30");
    // Friday's late slot still counts just after midnight on Saturday.
    expect(dueSlot(at("2026-12-05T00:10:00"), ["23:45"])).toBe("2026-12-04 23:45");
    // Sunday's late slot does not count on Monday morning.
    expect(dueSlot(at("2026-12-07T00:10:00"), ["23:45"])).toBeNull();
  });
});

describe("the next scheduled run", () => {
  it("is the next time on a weekday; none without a schedule", () => {
    expect(nextSlot(at("2026-12-04T08:00:00"), TIMES)).toEqual({ time: "08:30", day: "today" });
    expect(nextSlot(at("2026-12-04T08:30:00"), TIMES)).toEqual({ time: "12:30", day: "today" });
    expect(nextSlot(at("2026-12-03T17:00:00"), TIMES)).toEqual({ time: "08:30", day: "tomorrow" });
    // Friday evening and the weekend: Monday.
    expect(nextSlot(at("2026-12-04T17:00:00"), TIMES)).toEqual({ time: "08:30", day: "Monday" });
    expect(nextSlot(at("2026-12-05T10:00:00"), TIMES)).toEqual({ time: "08:30", day: "Monday" });
    expect(nextSlot(at("2026-12-06T10:00:00"), TIMES)).toEqual({ time: "08:30", day: "tomorrow" });
    expect(nextSlot(at("2026-12-04T17:00:00"), [])).toBeNull();
  });
});

describe("RESEARCH_SCHEDULE", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("reads IST times, sorted and without repeats; unset means no schedule", () => {
    vi.stubEnv("RESEARCH_SCHEDULE", " 16:00, 08:30,08:30 ");
    expect(workerEnv().RESEARCH_SCHEDULE).toEqual(["08:30", "16:00"]);
    vi.stubEnv("RESEARCH_SCHEDULE", "");
    expect(workerEnv().RESEARCH_SCHEDULE).toEqual([]);
    expect(workerEnv().RESEARCH_SCHEDULE_MAX_PER_DAY).toBe(4);
  });

  it("refuses a malformed schedule or cap", () => {
    vi.stubEnv("RESEARCH_SCHEDULE", "8:30");
    expect(() => workerEnv()).toThrow(/RESEARCH_SCHEDULE/);
    vi.stubEnv("RESEARCH_SCHEDULE", "08:30");
    vi.stubEnv("RESEARCH_SCHEDULE_MAX_PER_DAY", "50");
    expect(() => workerEnv()).toThrow(/RESEARCH_SCHEDULE_MAX_PER_DAY/);
  });
});
