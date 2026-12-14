/**
 * Story warnings for editors (Step 5), decided by application code after the gate: old news
 * reported again, a headline that goes beyond the official source, a story resting only on
 * attribution, an "order" that is only a letter of intent. They never change a status.
 */
import { CLAIM_AMOUNT, checkFigure } from "./figures";
import { decidesStory, type CandidateReport, type StoryFlag } from "./types";

/** News agencies whose copy many sites run; a report crediting one is that agency's story. */
const WIRES: readonly [string, RegExp][] = [
  ["PTI", /\bPTI\b|press trust of india/i],
  ["IANS", /\bIANS\b/],
  ["ANI", /\bANI\b/],
  ["Reuters", /\breuters\b/i],
  ["Bloomberg", /\bbloomberg\b/i],
  ["AFP", /\bAFP\b/],
  ["AP", /\(AP\)|\bassociated press\b/i],
];

/** The news agency a text credits, or null. */
export function wireOf(text: string): string | null {
  return WIRES.find(([, re]) => re.test(text))?.[0] ?? null;
}

/** An official source dated this long before the story may be old news reported again. */
const OLD_NEWS_DAYS = 7;
const DAY_MS = 24 * 3_600_000;

/** Claims of a record or first in a headline. */
const SUPERLATIVE =
  /\b(?:record(?:[- ](?:high|low|profit|revenue|sales))?|all[- ]time[- ](?:high|low)|highest[- ]ever|lowest[- ]ever|best[- ]ever|first[- ]ever|biggest|largest)\b/i;
/** The official passage says something of the kind (it need not be the same word). */
const SUPERLATIVE_IN_SOURCE =
  /\brecord\b|all[- ]time|\bever\b|\bhighest\b|\blowest\b|\bbiggest\b|\blargest\b|\bbest\b|\bfirst\b/i;

/**
 * Warnings for a verified story. `excerpts`: the passage of each evidence item the matcher judged
 * (by evidence id), the same text the gate checked.
 */
export function storyFlags(
  c: Pick<CandidateReport, "headline" | "publishedAt" | "claims" | "evidence">,
  excerpts: ReadonlyMap<string, string>,
): StoryFlag[] {
  const flags: StoryFlag[] = [];
  const byId = new Map(c.evidence.map((e) => [e.id, e]));
  const material = c.claims.filter(decidesStory);

  // Current official pages that support a material claim, and the passages read from them.
  const supporting = [
    ...new Set(
      material.flatMap((a) =>
        a.links.filter((l) => l.relation === "supports").map((l) => l.evidenceId),
      ),
    ),
  ]
    .map((id) => byId.get(id))
    .filter((e) => e !== undefined)
    .filter((e) => e.kind === "primary" && e.retrieval === "page" && !e.stale);
  const passages = supporting.map((e) => excerpts.get(e.id) ?? "").filter(Boolean);

  // Old news: the official source supporting the story is dated days before it.
  const storyTime = c.publishedAt ? Date.parse(c.publishedAt) : NaN;
  if (!Number.isNaN(storyTime)) {
    const dated = supporting
      .filter((e) => e.publishedAt && !Number.isNaN(Date.parse(e.publishedAt)))
      .sort((a, b) => Date.parse(a.publishedAt!) - Date.parse(b.publishedAt!));
    const oldest = dated[0];
    if (oldest) {
      const days = Math.floor((storyTime - Date.parse(oldest.publishedAt!)) / DAY_MS);
      if (days >= OLD_NEWS_DAYS)
        flags.push({
          kind: "old_news",
          note: `The official source (${oldest.publisher}) is dated ${oldest.publishedAt!.slice(0, 10)}, ${days} days before this story: it may be old news reported again.`,
        });
    }
  }

  if (passages.length > 0) {
    // Headline figures the official passages don't contain (as written or as a conversion).
    const figures = [...new Set([...c.headline.matchAll(CLAIM_AMOUNT)].map((m) => m[0].trim()))];
    for (const f of figures)
      if (!passages.some((p) => checkFigure(f, p, figures, c.headline).found))
        flags.push({
          kind: "headline_figure",
          note: `The headline's “${f}” is not in the official source (as written or as a conversion).`,
        });
    // "Record", "biggest", "all-time high": the official passages must say something of the kind.
    const superlative = c.headline.match(SUPERLATIVE)?.[0];
    if (superlative && !passages.some((p) => SUPERLATIVE_IN_SOURCE.test(p)))
      flags.push({
        kind: "headline_superlative",
        note: `The headline says “${superlative}”; the official source doesn't say so.`,
      });
  }

  if (
    material.length > 0 &&
    material.every((a) => a.basis === "attributed") &&
    !material.some((a) => a.status === "verified")
  )
    flags.push({
      kind: "attributed_only",
      note: "Every material claim is attributed (“sources said”, “the company said”) and none is confirmed by an official source: report it as attribution, not fact.",
    });

  if (
    material.some((a) => a.calculations?.results.some((r) => r.check === "order_type" && !r.passed))
  )
    flags.push({
      kind: "order_not_confirmed",
      note: "The story reports an order, but the official source describes only a letter of intent or lowest-bidder (L1) status.",
    });

  return flags;
}
