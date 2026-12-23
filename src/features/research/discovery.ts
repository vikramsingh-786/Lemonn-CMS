import "server-only";
import { randomUUID } from "node:crypto";
import { DEFAULT_SOURCES, sourceDomain, type NewsSource } from "@/features/dashboard/data";
import { Prisma } from "@/generated/prisma/client";
import { pool } from "@/lib/pool";
import { FetchError, isWithinDomain } from "@/lib/safe-fetch";
import { db } from "@/lib/db";
import { workerEnv, type ServerEnv } from "@/lib/env";
import { freshFrom } from "./freshness";
import { discoverOfficial } from "./official-discovery";
import { passIdFor } from "./operations";
import { saveOffTopic } from "./run-store";
import { NEWS_SITEMAPS, readNewsSitemaps, type RawItem } from "./sitemaps";
import { searchTavily } from "./tavily";
import { TOPICS, classifyTopics } from "./topics";
import {
  DRAFT_TARGET,
  type DiscoveredItem,
  type DiscoveryMethod,
  type OffTopicItem,
  type ResearchRun,
  type SourceCoverage,
} from "./types";

// Safety cap only: covers a full 24h for the busiest source (~165 on-topic/day, Oct 2026).
const MAX_PER_SOURCE = 200;
const CONCURRENCY = 3;
const MAX_TAVILY_CALLS = 20;
/** Off-topic stories kept per source for editors to check the topic filter (titles only). */
const MAX_OFF_TOPIC_PER_SOURCE = 100;

/** True when the source has no sitemap, so a Tavily key is required up front. */
export function needsTavily(source: NewsSource): boolean {
  return !NEWS_SITEMAPS[source.id];
}

/** A new run for `sources` over `window`; nothing runs until its first step. */
export function newRun(
  sources: readonly NewsSource[],
  window: ResearchRun["window"],
  startedBy?: string,
): ResearchRun {
  const runId = randomUUID();
  const run: ResearchRun = {
    runId,
    ...(startedBy && { startedBy }),
    sourceIds: sources.map((s) => s.id),
    window,
    stage: "discovering",
    currentStep: "discover",
    stageDetail: `Discovering news from ${sources.length} source${sources.length === 1 ? "" : "s"}`,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    draftTarget: DRAFT_TARGET,
    coverage: [],
    items: [],
    excluded: [],
    draftQueue: [],
    topicCounts: Object.fromEntries(TOPICS.map((t) => [t.name, 0])),
    counts: {
      resultsFound: 0,
      excludedUndated: 0,
      excludedStale: 0,
      duplicatesRemoved: 0,
      uniqueCandidates: 0,
      processed: 0,
      verified: 0,
      held: 0,
      drafts: 0,
      notProcessed: 0,
      searchesUsed: 0,
      aiCallsUsed: 0,
      pagesAttempted: 0,
      pagesFetched: 0,
      pagesBlocked: 0,
    },
    candidates: [],
    drafts: [],
    warnings: [],
    errorCounts: {},
    timings: [],
    shortfallReasons: [],
    error: null,
  };
  return run;
}

/**
 * Where the run's fresh stories start (freshness.ts): from the last run that completed before this
 * one, scheduled or by hand; the schedule if that can't be read.
 */
export async function freshStart(run: ResearchRun): Promise<string | undefined> {
  let times: readonly string[] = [];
  let days: readonly number[] | undefined;
  try {
    ({ RESEARCH_SCHEDULE: times, RESEARCH_DAYS: days } = workerEnv());
  } catch {
    // A bad schedule is reported by the tick; without a previous run, the last 16 hours.
  }
  let previous: { createdAt: Date } | null = null;
  try {
    previous = await db().researchRun.findFirst({
      where: {
        id: { not: run.runId },
        stage: "completed",
        createdAt: { lt: new Date(run.startedAt) },
        // A test run (test-run.ts) researched nothing: it isn't the previous run. Real runs have no
        // "test" key, and on PostgreSQL a missing key is NULL, which NOT alone would drop too.
        OR: [
          { data: { path: ["test"], equals: Prisma.AnyNull } },
          { NOT: { data: { path: ["test"], equals: true } } },
        ],
      },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    });
  } catch {
    // The database can't be read: the schedule decides.
  }
  return freshFrom(run.window, times, previous?.createdAt.getTime(), days);
}

/** Step 3 on a run: every chosen source, 3 at a time; the run fails only if every source failed. */
export async function discoverStep(run: ResearchRun, env: ServerEnv): Promise<void> {
  const started = Date.now();
  if (!run.window.freshFrom) {
    const from = await freshStart(run);
    if (from) run.window.freshFrom = from;
  }
  const sources = DEFAULT_SOURCES.filter((s) => run.sourceIds.includes(s.id));
  let done = 0;
  const offTopic: OffTopicItem[] = [];
  await pool(sources, CONCURRENCY, async (source) => {
    offTopic.push(...(await discoverSource(run, source, env.TAVILY_API_KEY)));
    run.stageDetail = `Discovering: ${++done} of ${sources.length} sources done`;
  });
  // Regulators' and exchanges' own announcements: the news before the sites report it.
  try {
    offTopic.push(...(await discoverOfficial(run)));
  } catch (e) {
    console.error("official discovery failed", run.runId, e);
    run.warnings.push("Official feeds (SEBI, RBI…) couldn't be read; only news sites were used.");
  }
  run.items.sort(newestFirst);
  await saveOffTopic(run.runId, offTopic.sort(newestFirst));
  run.timings.push({ stage: "discovery_total", ms: Date.now() - started });
  if (run.coverage.every((c) => c.status === "failed")) {
    run.stage = "failed";
    run.error = { code: "provider_unavailable", message: "Every enabled source failed." };
    run.stageDetail = "Discovery failed for every source";
    return;
  }
  run.stage = "ranking";
}

function newestFirst(a: { publishedAt: string | null }, b: { publishedAt: string | null }) {
  return (b.publishedAt ?? "").localeCompare(a.publishedAt ?? "");
}

/** Normalised https/http link on the source's own domain, or null. Blocks javascript: etc. */
function safeItemUrl(raw: string, domain: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return isWithinDomain(url.hostname, domain) ? url.toString() : null;
  } catch {
    return null;
  }
}

function countError(run: ResearchRun, provider: string, e: unknown) {
  const kind = e instanceof FetchError ? e.kind : "unavailable";
  run.errorCounts[`${provider}:${kind}`] = (run.errorCounts[`${provider}:${kind}`] ?? 0) + 1;
}

/** Discovers one source into `run`; returns the stories it dropped as off-topic. */
async function discoverSource(
  run: ResearchRun,
  source: NewsSource,
  tavilyKey: string | undefined,
): Promise<OffTopicItem[]> {
  const dropped: OffTopicItem[] = [];
  const started = Date.now();
  const domain = sourceDomain(source);
  const coverage: SourceCoverage = {
    sourceId: source.id,
    name: source.name,
    domain,
    status: "no_results",
    method: null,
    inWindow: 0,
    offTopic: 0,
    kept: 0,
  };

  try {
    let raw: RawItem[] | null = null;
    const sitemaps = NEWS_SITEMAPS[source.id];
    if (sitemaps) {
      coverage.method = "sitemap";
      try {
        raw = await readNewsSitemaps(sitemaps, domain);
      } catch (e) {
        countError(run, "sitemap", e);
        const reason = e instanceof FetchError ? e.message : "failed";
        run.warnings.push(`${source.name}: news sitemap ${reason}; used Tavily search instead.`);
      }
    }
    const method: DiscoveryMethod = raw ? "sitemap" : "tavily";
    coverage.method = method;
    if (!raw) {
      raw = await searchTavily(domain, {
        apiKey: tavilyKey,
        spendCall: () => void run.counts.searchesUsed++,
        // At most MAX_TAVILY_CALLS for the whole run, crashes and resumes included.
        ledger: {
          runId: run.runId,
          stage: "discover",
          passId: await passIdFor(run, "discover"),
          limits: { tavily: MAX_TAVILY_CALLS },
          perRun: true,
        },
      });
    }

    const start = Date.parse(run.window.start);
    const end = Date.parse(run.window.end);
    const candidates: DiscoveredItem[] = [];
    for (const item of raw) {
      const url = safeItemUrl(item.url, domain);
      if (!url || !item.title) continue;
      const t = item.publishedAt ? Date.parse(item.publishedAt) : null;
      if (t !== null && (t < start || t > end)) continue;
      coverage.inWindow++;
      const topics = classifyTopics(item.title, item.snippet, url);
      if (topics.length === 0) {
        coverage.offTopic++;
        dropped.push({
          url,
          title: item.title,
          publisher: source.name,
          publishedAt: item.publishedAt,
        });
        continue;
      }
      candidates.push({
        url,
        title: item.title,
        snippet: item.snippet,
        publishedAt: item.publishedAt,
        sourceId: source.id,
        publisher: source.name,
        method,
        topics,
      });
    }

    const kept = candidates.sort(newestFirst).slice(0, MAX_PER_SOURCE);
    for (const item of kept) {
      for (const topic of item.topics) run.topicCounts[topic] = (run.topicCounts[topic] ?? 0) + 1;
    }
    run.items.push(...kept);
    run.counts.resultsFound += coverage.inWindow;
    coverage.kept = kept.length;
    coverage.status = kept.length > 0 ? "ok" : "no_results";
  } catch (e) {
    countError(run, coverage.method ?? "sitemap", e);
    coverage.status = "failed";
    coverage.message = e instanceof FetchError ? e.message : "discovery failed";
  } finally {
    run.coverage.push(coverage); // only finished sources appear in coverage
    run.timings.push({ stage: source.name, ms: Date.now() - started });
  }
  return dropped.sort(newestFirst).slice(0, MAX_OFF_TOPIC_PER_SOURCE);
}
