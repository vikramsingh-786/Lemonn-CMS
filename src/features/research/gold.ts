import "server-only";
/**
 * The gold set (Step 5, Phase E): stories whose correct verification result an editor has
 * confirmed, replayed through the real gate and warning code to measure accuracy. A case is a
 * story exported from a run (`caseFromRun`): its claims with the AI's evidence links, the
 * evidence records and the passages the matcher saw. Replay calls no provider: it checks the
 * application code's decisions (statuses, figure checks, warnings), not the AI's matching.
 * Replay reads each document as the stored passage (its first 300 characters, the cover and
 * letterhead, then the windows the matcher saw), not the full text: enough for every check.
 */
import { storyFlags } from "./flags";
import type { ExtractedClaim } from "./gemini";
import { knownAuthorityDomain, type DomainCheck } from "./official-domains";
import type { EvidencePassage } from "./run-store";
import {
  decidesStory,
  type CandidateReport,
  type CandidateStatus,
  type ClaimAssessment,
  type ClaimStatus,
  type EvidenceRecord,
  type OfficialSourceCheck,
  type StoryFlag,
} from "./types";
import { gate } from "./verify";

export type GoldClaim = Pick<
  ClaimAssessment,
  | "id"
  | "type"
  | "materiality"
  | "authority"
  | "figures"
  | "stage"
  | "basis"
  | "links"
  | "supporting"
> & {
  text: string;
  authorityKind: NonNullable<ClaimAssessment["authorityKind"]>;
  parentName?: string | null;
};

export type GoldResult = {
  status: CandidateStatus;
  /** The claims that decide the story (decidesStory), by claim id. */
  claims: Record<string, ClaimStatus>;
  flags: StoryFlag["kind"][];
};

export type GoldCase = {
  /** File name without .json. */
  id: string;
  /** What the story is and why the expected result is right (written by the editor). */
  note: string;
  /** Where the case came from, e.g. "run <runId>, story c3, exported 2026-12-04". */
  source: string;
  story: Pick<CandidateReport, "headline" | "url" | "publisher" | "publishedAt"> & {
    originalSource?: string;
  };
  claims: GoldClaim[];
  /** The evidence the matcher saw, each with its passage. */
  evidence: (EvidenceRecord & { passage: string })[];
  officialSources: OfficialSourceCheck[];
  /** The correct result. Exported as the run's result: the editor corrects it to the truth. */
  expected: GoldResult;
  /**
   * Set when the code is known to get this case wrong today (why). The case is then reported, not
   * failed; once the code gets it right, the test asks for this field to be removed.
   */
  knownMiss?: string;
};

/** A story of a run as a gold case; null when it has no stored evidence to replay. */
export function caseFromRun(
  c: CandidateReport,
  passages: Readonly<Record<string, EvidencePassage>>,
  source: string,
): GoldCase | null {
  const evidence = c.evidence
    .filter((e) => passages[e.id])
    .map((e) => ({ ...e, passage: passages[e.id]!.text }));
  const material = c.claims.filter(decidesStory);
  if (evidence.length === 0 || material.length === 0) return null;
  const officialEvidence = (a: ClaimAssessment) =>
    c.evidence.some(
      (e) =>
        e.organisation === a.authority &&
        (e.sourceType === "official_company" || e.sourceType === "official_filing"),
    );
  return {
    id: slug(c.headline),
    note: "",
    source,
    story: {
      headline: c.headline,
      url: c.url,
      publisher: c.publisher,
      publishedAt: c.publishedAt,
      ...(c.originalSource && { originalSource: c.originalSource }),
    },
    claims: c.claims.map((a) => ({
      id: a.id,
      text: a.claim,
      type: a.type,
      materiality: a.materiality,
      ...(a.supporting && { supporting: true as const }),
      authority: a.authority,
      // Older runs didn't keep it: a known regulator/government isn't a company; else by evidence.
      authorityKind:
        a.authorityKind ??
        (knownAuthorityDomain(a.authority)
          ? "regulator"
          : officialEvidence(a)
            ? "company"
            : "other"),
      ...(a.parentName && { parentName: a.parentName }),
      figures: a.figures,
      stage: a.stage,
      basis: a.basis ?? "fact",
      links: a.links,
    })),
    evidence,
    officialSources: c.officialSources,
    expected: resultOf(c),
  };
}

/** Runs a case through the gate and the story warnings, exactly as verification does. */
export function replay(g: GoldCase): GoldResult {
  const items = g.evidence.map(({ passage, ...record }) => ({
    text: passage,
    claimIds: new Set(
      g.claims.filter((cl) => cl.links.some((l) => l.evidenceId === record.id)).map((cl) => cl.id),
    ),
    record,
  }));
  const c: CandidateReport = {
    id: "gold",
    rank: 1,
    headline: g.story.headline,
    url: g.story.url,
    publisher: g.story.publisher,
    publishedAt: g.story.publishedAt,
    otherReports: [],
    status: "verifying",
    statusReason: "",
    primaryEvidenceFound: false,
    claims: g.claims.map((cl) => ({
      id: cl.id,
      claim: cl.text,
      type: cl.type,
      status: "unverified",
      materiality: cl.materiality,
      ...(cl.supporting && { supporting: true as const }),
      authority: cl.authority,
      figures: cl.figures,
      stage: cl.stage,
      basis: cl.basis,
      links: [],
      evidenceUrls: [],
      explanation: "",
      gaps: "",
    })),
    claimCounts: {
      verified: 0,
      partially_verified: 0,
      conflicting_evidence: 0,
      unverified: 0,
      verification_failed: 0,
    },
    evidence: items.map((e) => e.record),
    evidenceSearchFailures: 0,
    draftId: null,
    score: 0,
    rankReasons: [],
    topics: [],
    screenedBy: "rules",
    entities: [],
    officialSources: g.officialSources,
    independentSources: 0,
    verificationScore: null,
    verificationScoreReasons: [],
    ...(g.story.originalSource !== undefined && { originalSource: g.story.originalSource }),
  };
  const material = g.claims
    .filter((cl) => cl.materiality !== "low")
    .map((cl): ExtractedClaim & { id: string; parentName?: string | null } => ({
      id: cl.id,
      text: cl.text,
      type: cl.type,
      materiality: cl.materiality,
      entities: [],
      authority: cl.authority,
      authorityKind: cl.authorityKind,
      figures: cl.figures,
      authorityWebsite: "",
      stage: cl.stage,
      basis: cl.basis,
      parentName: cl.parentName ?? null,
    }));
  const links = g.claims.flatMap((cl) =>
    cl.links.map((l) => ({
      claimId: cl.id,
      evidenceId: l.evidenceId,
      relation: l.relation,
      explanation: "",
      unconfirmed: "",
    })),
  );
  const domains = new Map<string, DomainCheck>(g.officialSources.map((s) => [s.entity, s]));
  const excerpts = new Map(g.evidence.map((e) => [e.id, e.passage]));
  gate(c, material, items, links, domains, excerpts);
  c.flags = storyFlags(c, excerpts);
  return resultOf(c);
}

/** The parts of a verified story the gold set judges. */
export function resultOf(c: CandidateReport): GoldResult {
  return {
    status: c.status,
    claims: Object.fromEntries(c.claims.filter(decidesStory).map((a) => [a.id, a.status])),
    flags: (c.flags ?? []).map((f) => f.kind),
  };
}

function slug(s: string): string {
  return (
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60) || "story"
  );
}
