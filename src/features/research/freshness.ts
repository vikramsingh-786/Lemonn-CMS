/**
 * Freshness: Google News favours the first reports of an event, so the stories published since the
 * previous run (scheduled or started by hand) come first at every step that chooses (ranking, verification, drafting).
 * Discovery still reads 24 h: older stories are verified and drafted only while too few fresh ones
 * can be (the window widens back, the fresh ones are never taken twice).
 */

/**
 * The fresh part starts this long before the previous scheduled run: a story published just before
 * that run often reaches the feeds after it started (the 5:56 pm story the 6:30 pm run missed).
 */
export const FRESH_MARGIN_MS = 60 * 60_000;

/** Without a schedule: the fresh part is the last this-many hours. */
export const FRESH_HOURS_UNSCHEDULED = 16;

/** A slot runs this long after its time at most (the tick can be late): it is this run's own. */
const OWN_SLOT_MS = 60 * 60_000;

const WEEKDAYS: readonly number[] = [1, 2, 3, 4, 5];
const IST_MS = 5.5 * 3_600_000;

/**
 * The previous scheduled run before a run starting at `at`: the latest schedule time (IST "HH:MM")
 * on a weekday before `at`, not counting the run's own slot (at most an hour before `at`). Null
 * without a schedule or when none is in the last 7 days.
 */
export function previousSlot(
  at: number,
  times: readonly string[],
  days: readonly number[] = WEEKDAYS,
): number | null {
  let best: number | null = null;
  for (let back = 0; back <= 7; back++) {
    const day = new Date(at + IST_MS - back * 24 * 3_600_000).toISOString().slice(0, 10);
    if (!days.includes(new Date(`${day}T00:00:00Z`).getUTCDay())) continue;
    for (const t of times) {
      const slot = Date.parse(`${day}T${t}:00+05:30`);
      if (slot < at - OWN_SLOT_MS && (best === null || slot > best)) best = slot;
    }
    if (best !== null) return best;
  }
  return best;
}

/**
 * Where a run's fresh stories start: an hour before the previous run, never before the window
 * (Monday morning: the whole 24 h). The previous run is the last one that completed, scheduled or
 * started by hand (a 12 pm run by hand: the 6:30 pm run's fresh stories are from 11 am);
 * `previousRun` unknown, the previous scheduled slot; without a schedule, the last 16 hours.
 */
export function freshFrom(
  window: { start: string; end: string },
  times: readonly string[],
  previousRun?: number,
  days?: readonly number[],
): string | undefined {
  const end = Date.parse(window.end);
  const start = Date.parse(window.start);
  if (Number.isNaN(end) || Number.isNaN(start)) return undefined;
  const slot = previousRun ?? previousSlot(end, times, days);
  const from = slot === null ? end - FRESH_HOURS_UNSCHEDULED * 3_600_000 : slot - FRESH_MARGIN_MS;
  return new Date(Math.max(from, start)).toISOString();
}

/** The start of a run's fresh stories (ms), or undefined for a run from before freshness. */
export function freshSince(run: { window?: { freshFrom?: string } }): number | undefined {
  const t = Date.parse(run.window?.freshFrom ?? "");
  return Number.isNaN(t) ? undefined : t;
}

/**
 * Published at or after `since`. Undefined `since`: every story is fresh (no ordering by time).
 * An undated story is never fresh.
 */
export function isFresh(publishedAt: string | null, since: number | undefined): boolean {
  if (since === undefined) return true;
  const t = Date.parse(publishedAt ?? "");
  return !Number.isNaN(t) && t >= since;
}
