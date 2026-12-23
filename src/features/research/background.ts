import "server-only";
import { randomUUID } from "node:crypto";
/**
 * What the admins see of the background (Runs page): whether the worker and schedule are on, when
 * the trigger last called, the last scheduled run, and how many paid API calls runs have used.
 */
import { db } from "@/lib/db";
import { serverEnv, workerEnv } from "@/lib/env";
import { geminiCallUsd, imageUsd, TAVILY_SEARCH_USD } from "./pricing";
import { nextSlot } from "./schedule";
import { billingMonth, USAGE_FROM } from "./tavily-budget";

/** The trigger calls every 5 minutes; this long without a call means it has probably stopped. */
export const TICK_STALE_MS = 15 * 60_000;
const DAY_MS = 24 * 3_600_000;
const IST_MS = 5.5 * 3_600_000;

/**
 * When the trigger calls: 08:00 to 20:55 IST on the run days (RESEARCH_DAYS; cron-job.org
 * `*\/5 8-20 * * *` for every day, `... 1-5` for Monday to Friday, Asia/Kolkata), so Neon's free
 * compute sleeps the rest of the time. Outside these hours no call is expected, so the panel shows
 * "Off hours", not a warning. TRIGGER_DAYS is the default when no days are given.
 */
export const TRIGGER_DAYS = [1, 2, 3, 4, 5] as const;
export const TRIGGER_FROM_MIN = 8 * 60;
export const TRIGGER_TO_MIN = 21 * 60;

/** True when the triggers are meant to be calling at `ms`. */
export function inTriggerHours(ms: number, days: readonly number[] = TRIGGER_DAYS): boolean {
  const ist = new Date(ms + IST_MS);
  const minute = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return days.includes(ist.getUTCDay()) && minute >= TRIGGER_FROM_MIN && minute < TRIGGER_TO_MIN;
}

/** Records a tick (called by the tick route once its secret is checked). */
export async function recordTick(now = new Date()): Promise<void> {
  await db().workerTick.upsert({
    where: { id: "tick" },
    create: { id: "tick", at: now },
    update: { at: now },
  });
}

export type BackgroundStatus = {
  worker: boolean;
  schedule: string[];
  maxPerDay: number;
  next: { time: string; day: string } | null;
  lastTickAt: string | null;
  /**
   * Worker mode is on, it is (and was TICK_STALE_MS ago) within the trigger's hours, and the trigger
   * hasn't called for TICK_STALE_MS (or ever).
   */
  tickStale: boolean;
  /** Worker mode is on and it is outside the trigger's hours: no calls expected. */
  offHours: boolean;
  lastScheduled: { slot: string; runId: string | null; stage: string | null } | null;
};

export async function backgroundStatus(now = new Date()): Promise<BackgroundStatus> {
  const env = workerEnv();
  const worker = env.RESEARCH_DRIVER === "worker";
  const [tick, last] = await Promise.all([
    db().workerTick.findUnique({ where: { id: "tick" } }),
    db().scheduledRun.findFirst({ orderBy: { createdAt: "desc" } }),
  ]);
  const run = last?.runId
    ? await db().researchRun.findUnique({ where: { id: last.runId }, select: { stage: true } })
    : null;
  return {
    worker,
    schedule: worker ? env.RESEARCH_SCHEDULE : [],
    maxPerDay: env.RESEARCH_SCHEDULE_MAX_PER_DAY,
    next: worker ? nextSlot(now, env.RESEARCH_SCHEDULE, env.RESEARCH_DAYS) : null,
    lastTickAt: tick?.at.toISOString() ?? null,
    tickStale:
      worker &&
      inTriggerHours(now.getTime(), env.RESEARCH_DAYS) &&
      inTriggerHours(now.getTime() - TICK_STALE_MS, env.RESEARCH_DAYS) &&
      (!tick || now.getTime() - tick.at.getTime() > TICK_STALE_MS),
    offHours: worker && !inTriggerHours(now.getTime(), env.RESEARCH_DAYS),
    lastScheduled: last ? { slot: last.slot, runId: last.runId, stage: run?.stage ?? null } : null,
  };
}

export type UsageWindow = "today" | "week" | "month";
/** The operation journal's stage for a Gemini banner picture (recordImageCall). */
export const IMAGE_STAGE = "image";
export type ApiUsage = {
  /**
   * Calls (HTTP attempts, retries included: each counts against the provider's quota). `images`:
   * Gemini banner pictures, counted apart from Gemini's text calls (each costs more).
   */
  totals: Record<"tavily" | "gemini" | "images", Record<UsageWindow, number>>;
  /** Last 30 days by pipeline step (research steps only). */
  byStage: { stage: string; tavily: number; gemini: number }[];
  /** Tavily searches this calendar month (IST) and TAVILY_MONTHLY_LIMIT (null: no limit set). */
  tavilyMonth: { used: number; limit: number | null; start: string; end: string };
  /** Money spent (USD, estimated from list prices), same windows as `totals`. */
  spendUsd: Record<"tavily" | "gemini" | "images", Record<UsageWindow, number>>;
  /** Rupees per dollar for showing `spendUsd` (USD_INR). */
  usdInr: number;
  /** The IST day counting starts (API_USAGE_FROM): nothing before it is counted. */
  from: string;
};

/** API_USAGE_FROM's IST day (YYYY-MM-DD). */
const usageFromDay = () => serverEnv().API_USAGE_FROM ?? USAGE_FROM;

/** The start of API_USAGE_FROM's IST day: calls before it were made with earlier API keys. */
function usageFrom(): Date {
  return new Date(`${usageFromDay()}T00:00:00+05:30`);
}

/** The later of two dates. */
const later = (a: Date, b: Date) => (a > b ? a : b);

/**
 * Records one Gemini banner picture for the usage card (kept OPERATION_KEEP_DAYS, like calls), with
 * what it cost at `model`'s price.
 */
export async function recordImageCall(runId: string | null, model: string): Promise<void> {
  await db().operationResult.create({
    data: {
      key: `image:${randomUUID()}`,
      runId,
      passId: IMAGE_STAGE,
      stage: IMAGE_STAGE,
      provider: "gemini",
      inputHash: "",
      status: "completed",
      attempts: 1,
      usage: { costMicroUsd: Math.round(imageUsd(model) * 1_000_000) },
    },
  });
}

/** The usage-card step for "Fix with AI" in the article editor (Gemini, reasoning model). */
export const FIX_STAGE = "fix";

/**
 * Records one "Fix with AI" Gemini call for the usage card (kept OPERATION_KEEP_DAYS, like calls),
 * with its token counts and cost when Gemini answered.
 */
export async function recordFixCall(
  runId: string | null,
  usage?: Record<string, number> | null,
): Promise<void> {
  await db().operationResult.create({
    data: {
      key: `fix:${randomUUID()}`,
      runId,
      passId: FIX_STAGE,
      stage: FIX_STAGE,
      provider: "gemini",
      inputHash: "",
      status: "completed",
      attempts: 1,
      ...(usage && { usage }),
    },
  });
}

/**
 * Paid API calls from the operation journal: today (IST), the last 7 and the last 30 days, none
 * before API_USAGE_FROM.
 */
export async function apiUsage(now = new Date()): Promise<ApiUsage> {
  const todayStart = new Date(
    Date.parse(`${new Date(now.getTime() + IST_MS).toISOString().slice(0, 10)}T00:00:00+05:30`),
  );
  const from = usageFrom();
  const since = {
    today: later(todayStart, from),
    week: later(new Date(now.getTime() - 7 * DAY_MS), from),
    month: later(new Date(now.getTime() - 30 * DAY_MS), from),
  };
  const sums = await Promise.all(
    (Object.keys(since) as UsageWindow[]).map(async (w) => ({
      w,
      rows: await db().operationResult.groupBy({
        by: ["provider", "stage"],
        where: { createdAt: { gte: since[w] } },
        _sum: { attempts: true },
      }),
    })),
  );
  const totals: ApiUsage["totals"] = {
    tavily: { today: 0, week: 0, month: 0 },
    gemini: { today: 0, week: 0, month: 0 },
    images: { today: 0, week: 0, month: 0 },
  };
  const stages = new Map<string, { stage: string; tavily: number; gemini: number }>();
  for (const { w, rows } of sums)
    for (const r of rows) {
      if (r.provider !== "tavily" && r.provider !== "gemini") continue;
      const n = r._sum.attempts ?? 0;
      if (r.stage === IMAGE_STAGE) {
        totals.images[w] += n;
        continue;
      }
      totals[r.provider][w] += n;
      if (w === "month") {
        const s = stages.get(r.stage) ?? { stage: r.stage, tavily: 0, gemini: 0 };
        s[r.provider] += n;
        stages.set(r.stage, s);
      }
    }
  const ORDER = ["discover", "rank", "verify", "draft", FIX_STAGE];
  const env = serverEnv();
  return {
    spendUsd: await spend(since, env),
    usdInr: env.USD_INR ?? 96,
    from: usageFromDay(),
    totals,
    byStage: [...stages.values()].sort((a, b) => ORDER.indexOf(a.stage) - ORDER.indexOf(b.stage)),
    tavilyMonth: {
      used: await tavilyUsedThisMonth(now),
      ...billingMonth(now, usageFromDay()),
      limit: env.TAVILY_MONTHLY_LIMIT ?? null,
    },
  };
}

/**
 * Money spent per window (USD): Tavily searches at the plan's price per credit; Gemini calls at
 * what each cost when made (costMicroUsd); pictures at their price. Calls recorded before costs
 * were (10 Dec 2026) are priced from their token counts: ranking at the fast model, drafting at
 * the reasoning model, verification by what the call returned (claims: fast; matches: reasoning).
 */
async function spend(
  since: Record<UsageWindow, Date>,
  env: Pick<ReturnType<typeof serverEnv>, "GEMINI_MODEL_FAST" | "GEMINI_MODEL_REASONING">,
): Promise<ApiUsage["spendUsd"]> {
  const rows = await db().operationResult.findMany({
    where: { createdAt: { gte: since.month }, provider: { in: ["tavily", "gemini"] } },
    select: {
      key: true,
      provider: true,
      stage: true,
      attempts: true,
      usage: true,
      createdAt: true,
    },
  });
  const usageOf = (u: unknown) =>
    u && typeof u === "object" && !Array.isArray(u) ? (u as Record<string, unknown>) : null;
  // Older verification calls: which model made them, from what they returned.
  const legacyVerify = rows
    .filter((r) => r.provider === "gemini" && r.stage === "verify")
    .filter((r) => {
      const u = usageOf(r.usage);
      return u !== null && typeof u.costMicroUsd !== "number";
    })
    .map((r) => r.key);
  const matched = new Set(
    legacyVerify.length === 0
      ? []
      : (
          await db().operationResult.findMany({
            where: { key: { in: legacyVerify } },
            select: { key: true, result: true },
          })
        )
          .filter((r) => {
            const out = usageOf(r.result);
            return out !== null && "links" in out;
          })
          .map((r) => r.key),
  );

  const out: ApiUsage["spendUsd"] = {
    tavily: { today: 0, week: 0, month: 0 },
    gemini: { today: 0, week: 0, month: 0 },
    images: { today: 0, week: 0, month: 0 },
  };
  for (const r of rows) {
    const u = usageOf(r.usage);
    let usd: number;
    let kind: keyof ApiUsage["spendUsd"];
    if (r.provider === "tavily") {
      kind = "tavily";
      usd = r.attempts * TAVILY_SEARCH_USD;
    } else if (r.stage === IMAGE_STAGE) {
      kind = "images";
      usd =
        typeof u?.costMicroUsd === "number"
          ? u.costMicroUsd / 1_000_000
          : imageUsd("gemini-nano-banana-2.1") * r.attempts;
    } else {
      kind = "gemini";
      if (typeof u?.costMicroUsd === "number") usd = u.costMicroUsd / 1_000_000;
      else {
        const model =
          r.stage === "rank" || (r.stage === "verify" && !matched.has(r.key))
            ? env.GEMINI_MODEL_FAST
            : env.GEMINI_MODEL_REASONING;
        usd = geminiCallUsd(model, u, r.createdAt);
      }
    }
    for (const w of Object.keys(since) as UsageWindow[])
      if (r.createdAt >= since[w]) out[kind][w] += usd;
  }
  return out;
}

/**
 * Tavily searches (HTTP attempts) this billing month: since the plan last renewed (it renews on
 * API_USAGE_FROM's day of the month, e.g. the 10th), and never before API_USAGE_FROM.
 */
export async function tavilyUsedThisMonth(now = new Date()): Promise<number> {
  const cycle = billingMonth(now, usageFromDay());
  const start = later(new Date(`${cycle.start}T00:00:00+05:30`), usageFrom());
  const rows = await db().operationResult.aggregate({
    where: { provider: "tavily", createdAt: { gte: start } },
    _sum: { attempts: true },
  });
  return rows._sum.attempts ?? 0;
}
