import "server-only";
import { db } from "@/lib/db";
import type { Cluster } from "./rank";
import type { CandidateStatus, ResearchRun } from "./types";

/** How long handled stories are remembered: discovery's 24 h window plus 2 days' margin. */
export const SEEN_DAYS = 3;
const DAY_MS = 24 * 3_600_000;

/**
 * A same headline at another URL counts only within a day and with at least this many words, so a
 * recurring title ("Stocks to watch today") never hides the next day's story.
 */
const TITLE_MATCH_MS = DAY_MS;
const TITLE_MIN_WORDS = 5;

/**
 * Verification reached a decision. Failed or unfinished stories are not recorded: they are retried.
 * A verified or partially verified story is recorded only once it is drafted: one that missed the
 * draft places is left for the next run to draft.
 */
const HANDLED: ReadonlySet<CandidateStatus> = new Set([
  "conflicting_evidence",
  "unverified",
  "irrelevant",
  "already_covered",
]);

/**
 * An unverified story is skipped only this long: its official source may appear later (a filing
 * made after the morning run), so a later run checks it again.
 */
export const UNVERIFIED_RETRY_MS = 6 * 3_600_000;

/** The headline compared across runs: lower-case letters and digits ("Rs 1,219 cr" = "rs 1219 cr"). */
export function titleKey(title: string): string {
  return (
    title
      .toLowerCase()
      .replace(/(\d),(?=\d)/g, "$1")
      .match(/[\p{L}\p{N}]+/gu) ?? []
  ).join(" ");
}

export type SeenStory = { status: string; seenAt: Date };
export type SeenLookup = { byUrl: Map<string, SeenStory>; byTitle: Map<string, SeenStory> };

/**
 * Stories other runs handled among these canonical URLs and headlines: URLs from the last
 * SEEN_DAYS, headlines from the last day. Also forgets rows older than SEEN_DAYS.
 */
export async function findSeen(
  runId: string,
  urls: readonly string[],
  titles: readonly string[],
  now = Date.now(),
): Promise<SeenLookup> {
  const since = new Date(now - SEEN_DAYS * DAY_MS);
  await db().seenStory.deleteMany({ where: { seenAt: { lt: since } } });
  const keys = [...new Set(titles.map(titleKey))].filter(
    (k) => k.split(" ").length >= TITLE_MIN_WORDS,
  );
  const rows = await db().seenStory.findMany({
    where: {
      runId: { not: runId },
      seenAt: { gte: since },
      OR: [{ url: { in: [...new Set(urls)] } }, { titleKey: { in: keys } }],
    },
  });
  const lookup: SeenLookup = { byUrl: new Map(), byTitle: new Map() };
  for (const r of rows) {
    if (r.status === "unverified" && r.seenAt.getTime() < now - UNVERIFIED_RETRY_MS) continue;
    const seen = { status: r.status, seenAt: r.seenAt };
    if (urls.includes(r.url)) lookup.byUrl.set(r.url, seen);
    if (keys.includes(r.titleKey) && r.seenAt.getTime() >= now - TITLE_MATCH_MS)
      lookup.byTitle.set(r.titleKey, seen);
  }
  return lookup;
}

/** Splits clusters into new ones and ones an earlier run handled (with what it found). */
export function dropSeen(
  clusters: readonly Cluster[],
  seen: SeenLookup,
): { fresh: Cluster[]; dropped: { cluster: Cluster; seen: SeenStory }[] } {
  const fresh: Cluster[] = [];
  const dropped: { cluster: Cluster; seen: SeenStory }[] = [];
  for (const cluster of clusters) {
    let hit: SeenStory | undefined;
    for (const item of [cluster.lead, ...cluster.others]) {
      hit = seen.byUrl.get(item.canonical) ?? seen.byTitle.get(titleKey(item.title));
      if (hit) break;
    }
    if (hit) dropped.push({ cluster, seen: hit });
    else fresh.push(cluster);
  }
  return { fresh, dropped };
}

/**
 * Records the run's stories that verification decided on, and the drafted ones (every report's
 * canonical URL). Called after each saved step; repeating it adds nothing. A story an earlier run
 * recorded and this run checked again (an unverified one, retried) is recorded as this run's.
 */
export async function rememberHandled(
  run: ResearchRun,
  canonical: (url: string) => string,
): Promise<void> {
  const data = run.candidates
    .filter((c) => c.draftId || HANDLED.has(c.status))
    .flatMap((c) =>
      [{ url: c.url, title: c.headline }, ...c.otherReports].map((r) => ({
        url: canonical(r.url),
        title: r.title.slice(0, 300),
        titleKey: titleKey(r.title),
        runId: run.runId,
        status: c.status,
        eventKeys: c.draftId ? (c.eventKeys ?? []) : [],
      })),
    );
  if (data.length === 0) return;
  await db().seenStory.createMany({ data, skipDuplicates: true });
  // Rows from earlier runs (an unverified story checked again): this run's outcome and time, so
  // the retry clock restarts instead of checking it again every run.
  const byStatus = new Map<string, string[]>();
  for (const d of data) byStatus.set(d.status, [...(byStatus.get(d.status) ?? []), d.url]);
  for (const [status, urls] of byStatus)
    await db().seenStory.updateMany({
      where: { url: { in: urls }, runId: { not: run.runId } },
      data: { runId: run.runId, status, seenAt: new Date() },
    });
  // A story drafted after its row was first written (verified rows are written once drafted, but a
  // retried run may draft later): its event is kept on the row.
  const byEvent = new Map<string, { keys: string[]; urls: string[] }>();
  for (const d of data) {
    if (d.eventKeys.length === 0) continue;
    const id = d.eventKeys.join("\n");
    const group = byEvent.get(id) ?? { keys: d.eventKeys, urls: [] };
    group.urls.push(d.url);
    byEvent.set(id, group);
  }
  for (const { keys, urls } of byEvent.values())
    await db().seenStory.updateMany({
      where: { url: { in: urls }, eventKeys: { isEmpty: true } },
      data: { eventKeys: keys },
    });
}

/**
 * Event keys (eventKeys) of stories other runs drafted in the last SEEN_DAYS: a story about one of them is the same
 * news from another publisher, and is not checked or drafted again.
 */
export async function draftedEvents(runId: string, now = Date.now()): Promise<string[]> {
  const rows = await db().seenStory.findMany({
    where: {
      runId: { not: runId },
      eventKeys: { isEmpty: false },
      seenAt: { gte: new Date(now - SEEN_DAYS * DAY_MS) },
    },
    select: { eventKeys: true },
  });
  return [...new Set(rows.flatMap((r) => r.eventKeys))];
}
