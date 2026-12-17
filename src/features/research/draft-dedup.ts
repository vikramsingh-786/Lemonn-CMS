import "server-only";
import { db } from "@/lib/db";
import { FetchError } from "@/lib/safe-fetch";
import { freshSince } from "./freshness";
import { buildDraftQueue } from "./draft-score";
import { mainClaim } from "./event";
import { findDuplicateStories, type DuplicateVerdict, type GeminiAccess } from "./gemini";
import { DRAFT_BACKUPS, DRAFT_TARGET, type CandidateReport, type ResearchRun } from "./types";

/**
 * The last check before drafting (Step 6a): one Gemini call over every story that could be drafted
 * and the headlines of articles written in the last few days, so one event is never written twice.
 * The rules (event keys, same figures) only catch events they can name; this catches the rest
 * ("SEBI tightens retail algo rules" and "SEBI's new framework for algo trading"). The AI only
 * points at pairs; which story stays is decided here (the better one in queue order), and a
 * failed check never stops drafting.
 */

/** Articles from the last few days whose events are not written again. */
const RECENT_DAYS = 3;
const MAX_RECENT = 80;
/** Stories sent to the check: every one that could be drafted, backups included. */
const POOL = 30;

export type RecentArticle = { headline: string; createdAt: Date };

/** The stories the check sees: drafted ones first (they stay), then the queue order. */
export function dedupPool(run: Pick<ResearchRun, "candidates">): CandidateReport[] {
  const byId = new Map(run.candidates.map((c) => [c.id, c]));
  const drafted = run.candidates.filter((c) => c.draftId);
  const queued = buildDraftQueue(run.candidates, POOL)
    .map((q) => byId.get(q.candidateId)!)
    .filter((c) => !c.draftId);
  return [...drafted, ...queued];
}

/**
 * Applies the AI's verdicts: stories it pairs are one event. In each group the first story in
 * `pool` order stays (a drafted one, else the best evidence); the others get a draftBlock naming
 * it. A group that includes a recent article drops every story not yet drafted. Returns the ids
 * dropped. Verdicts naming unknown ids, or a story twice, are ignored.
 */
export function applyDuplicates(
  pool: readonly CandidateReport[],
  verdicts: readonly DuplicateVerdict[],
  recent: readonly RecentArticle[],
): string[] {
  const order = new Map(pool.map((c, i) => [c.id, i]));
  const recentIds = new Map(recent.map((r, i) => [`r${i + 1}`, r]));
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    const p = parent.get(x) ?? x;
    if (p === x) return x;
    const root = find(p);
    parent.set(x, root);
    return root;
  };
  const reasons = new Map<string, string>();
  for (const v of verdicts) {
    if (!order.has(v.id) || v.id === v.sameAs) continue;
    if (!order.has(v.sameAs) && !recentIds.has(v.sameAs)) continue;
    if (!reasons.has(v.id)) reasons.set(v.id, v.reason.trim().slice(0, 300));
    parent.set(find(v.id), find(v.sameAs));
  }
  const groups = new Map<string, string[]>();
  for (const id of [...order.keys(), ...recentIds.keys()]) {
    const root = find(id);
    groups.set(root, [...(groups.get(root) ?? []), id]);
  }
  const dropped: string[] = [];
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const stories = members
      .filter((m) => order.has(m))
      .sort((a, b) => order.get(a)! - order.get(b)!);
    const earlier = members.map((m) => recentIds.get(m)).find(Boolean);
    const keeper = earlier ? null : pool[order.get(stories[0]!)!]!;
    for (const id of stories) {
      const c = pool[order.get(id)!]!;
      if (c === keeper || c.draftId) continue;
      const same = earlier
        ? `“${earlier.headline}” (written ${earlier.createdAt.toISOString().slice(0, 10)})`
        : `“${keeper!.headline}” in this run`;
      const why = reasons.get(id);
      c.draftBlock = `Same event as ${same}, found by the AI duplicate check${why ? `: ${why}` : "."}`;
      if (keeper) c.coveredBy = keeper.id;
      dropped.push(id);
    }
  }
  return dropped;
}

/** Rebuilds the draft queue from the candidates, keeping each story's earlier draft failure. */
export function refreshQueue(run: ResearchRun) {
  const old = new Map(run.draftQueue.map((q) => [q.candidateId, q]));
  run.draftQueue = buildDraftQueue(
    run.candidates,
    DRAFT_TARGET + DRAFT_BACKUPS,
    freshSince(run),
  ).map((q) => {
    const error = old.get(q.candidateId)?.draftError;
    return error ? { ...q, draftError: error } : q;
  });
}

/**
 * A story's draft failed: the reports of its event that were set aside for it (marked already
 * covered, or dropped by the duplicate check) are released, so the event can still be written.
 * A dropped story rejoins the queue; an already-covered one was never checked, so it waits for
 * "Verify this story". Returns true when the queue changed.
 */
export function releaseCovered(run: ResearchRun, failedId: string): boolean {
  const failed = run.candidates.find((c) => c.id === failedId);
  let changed = false;
  for (const c of run.candidates) {
    if (c.coveredBy !== failedId) continue;
    delete c.coveredBy;
    if (c.status === "already_covered") {
      c.status = "not_processed";
      c.statusReason = `The draft of the story this one repeated (“${failed?.headline ?? failedId}”) failed, so this report of the event can be drafted instead: use “Verify this story”.`;
    } else if (c.draftBlock) {
      delete c.draftBlock;
      changed = true;
    }
  }
  if (changed) refreshQueue(run);
  return changed;
}

export async function recentArticles(runId: string, now = Date.now()): Promise<RecentArticle[]> {
  return db().article.findMany({
    where: {
      runId: { not: runId },
      createdAt: { gte: new Date(now - RECENT_DAYS * 24 * 3_600_000) },
      // A rejected draft may have been wrong: its event can be written again.
      status: { not: "rejected" },
    },
    select: { headline: true, createdAt: true },
    orderBy: { createdAt: "desc" },
    take: MAX_RECENT,
  });
}

/**
 * Runs the check when the pool holds a story it hasn't seen (once per run, again only after more
 * stories were verified), then rebuilds the queue so backups fill the freed places. Never throws:
 * a failed check leaves the rule-based queue and one warning.
 */
export async function checkDuplicates(run: ResearchRun, access: GeminiAccess): Promise<void> {
  const pool = dedupPool(run);
  if (!pool.some((c) => !c.dedupChecked && !c.draftId)) return;
  const markChecked = () => pool.forEach((c) => (c.dedupChecked = true));
  try {
    const recent = await recentArticles(run.runId);
    if (pool.length + recent.length < 2) return markChecked();
    const verdicts = await findDuplicateStories(
      {
        stories: pool.map((c) => {
          const main = mainClaim(c);
          return {
            id: c.id,
            headline: c.headline,
            organisation: main?.parentName || main?.authority || c.entities[0] || "",
            mainClaim: main?.claim ?? "",
          };
        }),
        recent: recent.map((r, i) => ({ id: `r${i + 1}`, headline: r.headline })),
      },
      access,
    );
    const dropped = applyDuplicates(pool, verdicts, recent);
    if (dropped.length > 0) refreshQueue(run);
    markChecked();
  } catch (e) {
    const kind = e instanceof FetchError ? e.kind : "unavailable";
    run.errorCounts[`gemini:${kind}`] = (run.errorCounts[`gemini:${kind}`] ?? 0) + 1;
    const message = `AI duplicate check failed (${e instanceof FetchError ? e.message : "unexpected error"}); drafts were checked for repeats by the rules only.`;
    if (!run.warnings.includes(message)) run.warnings.push(message);
    markChecked();
  }
}
