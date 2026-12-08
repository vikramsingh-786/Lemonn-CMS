/**
 * Spreading a monthly Tavily allowance (TAVILY_MONTHLY_LIMIT, e.g. the free plan's 1,000 searches)
 * over the month, so it doesn't run out by the middle of it. Pure: no database, no clock.
 */

const IST_MS = 5.5 * 3_600_000;

/** Monday to Friday, as scheduled runs (schedule.ts). */
const WEEKDAYS: readonly number[] = [1, 2, 3, 4, 5];

/**
 * Scheduled runs left this month (IST), today included: run days from today to the month's end
 * times the runs per day (at least 1, for manual runs only).
 */
export function runsLeftThisMonth(
  now: Date,
  times: readonly string[],
  days: readonly number[] = WEEKDAYS,
): number {
  const today = new Date(now.getTime() + IST_MS).toISOString().slice(0, 10);
  const [y, m] = today.split("-").map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  let runDays = 0;
  for (let d = Number(today.slice(8, 10)); d <= last; d++)
    if (days.includes(new Date(Date.UTC(y, m - 1, d)).getUTCDay())) runDays++;
  return Math.max(1, runDays * Math.max(1, times.length));
}

/**
 * A verification pass's share of the monthly budget: what is left this month, split evenly over
 * the runs still to come.
 */
export function tavilyShare(limit: number, usedThisMonth: number, runsLeft: number): number {
  return Math.floor(Math.max(0, limit - usedThisMonth) / Math.max(1, runsLeft));
}
