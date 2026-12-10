/**
 * Spreading a monthly Tavily allowance (TAVILY_MONTHLY_LIMIT, e.g. the plan's 4,000 searches) over
 * the billing month, so it doesn't run out by the middle of it. Pure: no database, no clock.
 */

const IST_MS = 5.5 * 3_600_000;

/** Monday to Friday, as scheduled runs (schedule.ts). */
const WEEKDAYS: readonly number[] = [1, 2, 3, 4, 5];

/** When the paid Gemini and Tavily keys started: API_USAGE_FROM's default. */
export const USAGE_FROM = "2026-12-10";

/** The IST calendar day (YYYY-MM-DD) of `now`. */
const istDay = (now: Date) => new Date(now.getTime() + IST_MS).toISOString().slice(0, 10);

/** Day `day` of month `m` (1–12) of `y` as YYYY-MM-DD, or that month's last day when shorter. */
function dayOfMonth(y: number, m: number, day: number): string {
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1, Math.min(day, last))).toISOString().slice(0, 10);
}

/**
 * The Tavily billing month holding `now`: the plan renews every month on the day it started
 * (`from`, API_USAGE_FROM), so started 10 Dec it runs 10 Dec to 9 Jan. `start` is included and
 * `end` (the renewal day) is not; both are IST days (YYYY-MM-DD).
 */
export function billingMonth(now: Date, from: string = USAGE_FROM): { start: string; end: string } {
  const day = Number(from.slice(8, 10));
  const today = istDay(now);
  let [y, m] = today.split("-").map(Number) as [number, number];
  let start = dayOfMonth(y, m, day);
  if (start > today) {
    [y, m] = m === 1 ? [y - 1, 12] : [y, m - 1];
    start = dayOfMonth(y, m, day);
  }
  const [ny, nm] = m === 12 ? [y + 1, 1] : [y, m + 1];
  return { start, end: dayOfMonth(ny, nm, day) };
}

/**
 * Scheduled runs left before `until` (an IST day, excluded; default: the 1st of next month), today
 * included: run days times the runs per day (at least 1, for manual runs only).
 */
export function runsLeftThisMonth(
  now: Date,
  times: readonly string[],
  days: readonly number[] = WEEKDAYS,
  until?: string,
): number {
  const today = istDay(now);
  const [y, m] = today.split("-").map(Number) as [number, number];
  const stop = until ?? dayOfMonth(m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1, 1);
  let runDays = 0;
  for (
    let d = new Date(`${today}T00:00:00Z`);
    d.toISOString().slice(0, 10) < stop;
    d = new Date(d.getTime() + 24 * 3_600_000)
  )
    if (days.includes(d.getUTCDay())) runDays++;
  return Math.max(1, runDays * Math.max(1, times.length));
}

/**
 * A verification pass's share of the monthly budget: what is left this month, split evenly over
 * the runs still to come.
 */
export function tavilyShare(limit: number, usedThisMonth: number, runsLeft: number): number {
  return Math.floor(Math.max(0, limit - usedThisMonth) / Math.max(1, runsLeft));
}
