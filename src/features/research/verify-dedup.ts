import "server-only";
import { FetchError } from "@/lib/safe-fetch";
import { applyDuplicates, recentArticles } from "./draft-dedup";
import { buildDraftQueue } from "./draft-score";
import { findDuplicateStories, type GeminiAccess } from "./gemini";
import type { CandidateReport, ResearchRun } from "./types";

/**
 * The AI duplicate check before verification (Step 5a): one fast-model call over the stories the
 * pass may verify and the headlines of articles written in the last few days. Two publishers'
 * reports of one event would otherwise both be searched (Tavily) before the check before drafting
 * (draft-dedup.ts) dropped one. The rules (event.ts coveredBy) need the claims, so they only stop a
 * repeat after its claims are read; this stops it from the headline. The story verified first in
 * the pass's order stays; the others are set aside and wait for it (releaseAiTwins).
 */

/** Stories sent to the check: the ones the pass verifies, then the next ones it may extend to. */
export const VERIFY_DEDUP_POOL = 30;

/**
 * Marks the stories in `pool` the verdicts pair with an earlier story (or a recent article) as
 * already covered. Returns the stories set aside that were queued, so their places can go to the
 * next ones.
 */
export function setAsideDuplicates(
  pool: readonly CandidateReport[],
  verdicts: Parameters<typeof applyDuplicates>[1],
  recent: Parameters<typeof applyDuplicates>[2],
): CandidateReport[] {
  const dropped = new Set(applyDuplicates(pool, verdicts, recent));
  const freed: CandidateReport[] = [];
  for (const c of pool) {
    if (!dropped.has(c.id)) continue;
    if (c.status === "queued") freed.push(c);
    c.status = "already_covered";
    c.statusReason = `${c.draftBlock} Not verified, so its searches were saved.`;
    delete c.draftBlock; // the block is for checked stories; this one isn't checked
    if (c.coveredBy) c.aiDuplicateOf = c.coveredBy;
  }
  return freed;
}

/**
 * Runs the check once per pass. `pool` is the pass's order (stories it may verify). A failed check
 * never stops verification: the rules and the check before drafting still catch repeats. Returns
 * how many queued places were freed.
 */
export async function dedupBeforeVerify(
  run: ResearchRun,
  pool: readonly CandidateReport[],
  access: GeminiAccess,
): Promise<number> {
  const stories = pool.slice(0, VERIFY_DEDUP_POOL);
  try {
    const recent = await recentArticles(run.runId);
    if (stories.length + recent.length < 2) return 0;
    const verdicts = await findDuplicateStories(
      {
        stories: stories.map((c) => ({
          id: c.id,
          headline: c.headline,
          organisation: c.subject?.name ?? "",
          mainClaim: "",
        })),
        recent: recent.map((r, i) => ({ id: `r${i + 1}`, headline: r.headline })),
      },
      access,
    );
    const freed = setAsideDuplicates(stories, verdicts, recent);
    return freed.length;
  } catch (e) {
    // Out of budget or Gemini wanting paying first: verification reports that itself.
    if (e instanceof FetchError && (e.kind === "budget" || e.kind === "payment")) throw e;
    const kind = e instanceof FetchError ? e.kind : "unavailable";
    run.errorCounts[`gemini:${kind}`] = (run.errorCounts[`gemini:${kind}`] ?? 0) + 1;
    const message = `AI duplicate check before verification failed (${e instanceof FetchError ? e.message : "unexpected error"}); repeats are caught by the rules and the check before drafting.`;
    if (!run.warnings.includes(message)) run.warnings.push(message);
    return 0;
  }
}

/**
 * `keeper` has been verified: when it can't be drafted, the stories set aside for it are queued
 * again, so the event can still be written from another report. Returns how many were queued.
 */
export function releaseAiTwins(run: ResearchRun, keeper: CandidateReport): number {
  // Its event was already written or confirmed: another report of it would be covered too.
  if (keeper.status === "already_covered") return 0;
  const draftable = buildDraftQueue(run.candidates, run.candidates.length).some(
    (q) => q.candidateId === keeper.id,
  );
  if (draftable) return 0;
  let n = 0;
  for (const c of run.candidates) {
    if (c.aiDuplicateOf !== keeper.id || c.status !== "already_covered") continue;
    delete c.aiDuplicateOf;
    delete c.coveredBy;
    c.status = "queued";
    c.statusReason = `Waiting for verification: the story it repeated (“${keeper.headline}”) can't be drafted.`;
    n++;
  }
  return n;
}
