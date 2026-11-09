import type { CandidateReport, EvidenceRecord } from "@/features/research/types";

export function candidate(overrides: Partial<CandidateReport> = {}): CandidateReport {
  return {
    id: "c1",
    rank: 1,
    headline: "TVS Motor Q2 profit jumps 52% to ₹1,377 crore",
    url: "https://www.livemint.com/companies/tvs-q2.html",
    publisher: "Mint Markets",
    publishedAt: "2026-10-28T10:00:00.000Z",
    otherReports: [],
    status: "queued",
    statusReason: "",
    primaryEvidenceFound: false,
    claims: [],
    claimCounts: {
      verified: 0,
      partially_verified: 0,
      conflicting_evidence: 0,
      unverified: 0,
      verification_failed: 0,
    },
    evidence: [],
    evidenceSearchFailures: 0,
    draftId: null,
    score: 9,
    rankReasons: [],
    topics: ["Company announcements"],
    screenedBy: "rules",
    entities: [],
    officialSources: [],
    independentSources: 0,
    verificationScore: null,
    verificationScoreReasons: [],
    ...overrides,
  };
}

export function record(overrides: Partial<EvidenceRecord> = {}): EvidenceRecord {
  return {
    id: "c1-e1",
    kind: "primary",
    sourceType: "official_filing",
    organisation: "TVS Motor Company",
    url: "https://www.bseindia.com/xml-data/corpfiling/AttachLive/tvs.pdf",
    title: "Outcome of board meeting",
    publisher: "bseindia.com",
    publishedAt: null,
    retrieval: "page",
    retrievedAt: "2026-10-28T11:00:00.000Z",
    excerpt: "",
    ...overrides,
  };
}
