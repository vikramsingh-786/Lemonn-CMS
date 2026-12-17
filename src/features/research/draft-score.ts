import { sameEvent } from "./event";
import { sameStory } from "./same-story";
import { isFresh } from "./freshness";
import { decidesStory, type CandidateReport, type DraftQueueItem } from "./types";

/**
 * Verification score: how strongly official evidence backs a story's claims. It decides which
 * verified stories are drafted first (at most DRAFT_TARGET). Weights live here to be tuned.
 */
export const SCORE = {
  verified: { high: 10, medium: 6 },
  partially_verified: { high: 3, medium: 2 },
  /** Each distinct official page/PDF that supports a claim (not snippets, not stale). */
  officialPage: 2,
  officialPageMax: 6,
  /** Each independent publisher after merging copies of the same report. */
  independent: 1,
  independentMax: 3,
  staleEvidence: -2,
} as const;

export function verificationScore(c: CandidateReport): { score: number; reasons: string[] } {
  const reasons: string[] = [];
  let score = 0;
  const add = (points: number, reason: string) => {
    if (points === 0) return;
    score += points;
    reasons.push(`${reason} ${points > 0 ? "+" : "−"}${Math.abs(points)}`);
  };

  for (const a of c.claims) {
    if (a.materiality === "low" || !decidesStory(a)) continue;
    if (a.status === "verified" || a.status === "partially_verified") {
      add(SCORE[a.status][a.materiality], `${a.materiality} claim ${a.status.replace("_", " ")}`);
    }
  }

  const evidence = new Map(c.evidence.map((e) => [e.id, e]));
  const supportingPages = new Set(
    c.claims.flatMap((a) =>
      a.links
        .filter((l) => l.relation === "supports")
        .map((l) => evidence.get(l.evidenceId))
        .filter((e) => e && e.kind === "primary" && e.retrieval === "page" && !e.stale)
        .map((e) => e!.url),
    ),
  );
  add(
    Math.min(SCORE.officialPageMax, supportingPages.size * SCORE.officialPage),
    `${supportingPages.size} official page(s)`,
  );
  add(
    Math.min(SCORE.independentMax, c.independentSources * SCORE.independent),
    `${c.independentSources} independent publisher(s)`,
  );
  if (c.evidence.some((e) => e.stale)) add(SCORE.staleEvidence, "stale official source");
  return { score, reasons };
}

/**
 * The evidence bar: `verified`, or `partially_verified` with every HIGH-materiality claim verified.
 */
export function meetsEvidenceBar(c: CandidateReport): boolean {
  if (c.verificationScore === null) return false;
  if (c.status === "verified") return true;
  const high = c.claims.filter((a) => a.materiality === "high");
  return (
    c.status === "partially_verified" &&
    high.length > 0 &&
    high.every((a) => a.status === "verified")
  );
}

// Within a tier (verified, then partially verified): the most trending first, once measured
// before drafting (trending.ts), then the best evidence, then the better rank.
const bestFirst = (a: DraftQueueItem, b: DraftQueueItem) =>
  (b.trend ?? -1) - (a.trend ?? -1) || b.verificationScore - a.verificationScore || a.rank - b.rank;

/**
 * Draft queue, at most `target`, each tier the most trending first once measured, else best
 * evidence first (ties → better rank): stories that meet the
 * evidence bar, then every other partially verified story (drafted for the author to review before
 * publishing). Unverified and conflicting stories never qualify, nor a story with a draftBlock.
 * Each event is queued once: a story about the same event as one already queued (sharing an event key, or
 * see sameStory) is listed on that item instead.
 */
export function buildDraftQueue(
  candidates: readonly CandidateReport[],
  target: number,
  /**
   * Where the run's fresh stories start (freshness.ts freshSince). Given, every fresh story
   * (verified, then partially verified) is queued before any older one, and older ones fill the
   * places left, the latest first.
   */
  since?: number,
): DraftQueueItem[] {
  // A story whose headline news isn't the confirmed part, or is old, is never drafted (event.ts).
  const draftable = candidates.filter((c) => !c.draftBlock);
  const strong = draftable
    .filter(meetsEvidenceBar)
    .map((c) =>
      c.status === "verified"
        ? item(c, "ready_for_review", "All material claims verified by official sources.")
        : item(
            c,
            "needs_recheck",
            "Every high-materiality claim verified; some supporting claims are not.",
          ),
    )
    .sort(bestFirst);
  const partial = draftable
    .filter(
      (c) =>
        c.verificationScore !== null && c.status === "partially_verified" && !meetsEvidenceBar(c),
    )
    .map((c) => item(c, "needs_recheck", PARTIAL_REASON))
    .sort(bestFirst);
  const byId = new Map(candidates.map((c) => [c.id, c]));
  const fresh = (q: DraftQueueItem) => isFresh(byId.get(q.candidateId)!.publishedAt, since);
  const published = (q: DraftQueueItem) => byId.get(q.candidateId)!.publishedAt ?? "";
  const ordered = [...strong, ...partial];
  const older = [
    ...strong.filter((q) => !fresh(q)).sort((a, b) => published(b).localeCompare(published(a))),
    ...partial.filter((q) => !fresh(q)).sort((a, b) => published(b).localeCompare(published(a))),
  ];
  const queue: DraftQueueItem[] = [];
  for (const q of [...ordered.filter(fresh), ...older]) {
    const c = byId.get(q.candidateId)!;
    const first = queue.find((p) => {
      const other = byId.get(p.candidateId)!;
      return sameEvent(other.eventKeys, c.eventKeys) || sameStory(other, c);
    });
    if (first)
      (first.sameStory ??= []).push({
        candidateId: c.id,
        headline: c.headline,
        publisher: c.publisher,
      });
    else if (queue.length < target) queue.push(q);
  }
  return queue;
}

export const PARTIAL_REASON =
  "Partially verified: some claims have only partial support. The author must review before publishing.";

function item(
  c: CandidateReport,
  readiness: DraftQueueItem["readiness"],
  reason: string,
): DraftQueueItem {
  return {
    candidateId: c.id,
    rank: c.rank,
    headline: c.headline,
    verificationScore: c.verificationScore ?? 0,
    readiness,
    reason,
    ...(c.trend && { trend: c.trend.score }),
  };
}
