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

/** Verification reached a decision. Failed or unfinished stories are not recorded: they are retried. */
const HANDLED: ReadonlySet<CandidateStatus> = new Set([
  "verified",
  "partially_verified",
  "conflicting_evidence",
  "unverified",
  "irrelevant",
]);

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
 * Records the run's stories that verification decided on (every report's canonical URL). Called
 * after each saved step; repeating it adds nothing (a URL keeps its first record).
 */
export async function rememberHandled(
  run: ResearchRun,
  canonical: (url: string) => string,
): Promise<void> {
  const data = run.candidates
    .filter((c) => HANDLED.has(c.status) || c.draftId)
    .flatMap((c) =>
      [{ url: c.url, title: c.headline }, ...c.otherReports].map((r) => ({
        url: canonical(r.url),
        title: r.title.slice(0, 300),
        titleKey: titleKey(r.title),
        runId: run.runId,
        status: c.status,
      })),
    );
  if (data.length > 0) await db().seenStory.createMany({ data, skipDuplicates: true });
}
