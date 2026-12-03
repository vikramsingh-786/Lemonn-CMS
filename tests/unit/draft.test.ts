import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ResearchRun } from "@/features/research/types";
import type { ServerEnv } from "@/lib/env";
import { candidate, record } from "./fixtures";

vi.mock("@/features/research/gemini", () => ({ draftArticle: vi.fn() }));
vi.mock("@/features/research/run-store", () => ({
  saveRun: vi.fn(async () => true),
  stepInterrupted: vi.fn(async () => null),
  loadEvidence: vi.fn(async () => ({})),
}));

const gemini = await import("@/features/research/gemini");
const { draftStep } = await import("@/features/research/draft");
const { PARTIAL_REASON } = await import("@/features/research/draft-score");

const env: ServerEnv = {
  TAVILY_API_KEY: "t",
  GEMINI_API_KEY: "g",
  GEMINI_MODEL_FAST: "f",
  GEMINI_MODEL_REASONING: "r",
  NEWS_RESEARCH_MAX_VERIFY: 12,
  SIGNUP_ALLOWED_DOMAINS: undefined,
};

// A story whose only material claim is supported by a news report, not an official source.
const newsOnly = candidate({
  id: "c1",
  status: "partially_verified",
  verificationScore: 4,
  claims: [
    {
      id: "c1-k1",
      claim: "Equitas SFB CEO P N Vasudevan resigned on October 29",
      type: "leadership_change",
      status: "partially_verified",
      materiality: "high",
      authority: "Equitas Small Finance Bank",
      figures: ["October 29"],
      stage: "not_applicable",
      links: [{ evidenceId: "c1-e1", relation: "supports" }],
      evidenceUrls: [],
      explanation: "Only independent news reports support it, not an official source.",
      gaps: "",
    },
  ],
  evidence: [
    record({
      id: "c1-e1",
      kind: "secondary",
      sourceType: "independent_news",
      organisation: "cnbctv18.com",
      url: "https://www.cnbctv18.com/x",
      retrieval: "snippet",
      excerpt: "Equitas SFB CEO P N Vasudevan resigned on October 29.",
    }),
  ],
});

function makeRun(): ResearchRun {
  return {
    runId: "11111111-2222-3333-4444-555555555555",
    sourceIds: [],
    window: { start: "", end: "" },
    stage: "processing",
    currentStep: null,
    stageDetail: "",
    startedAt: "",
    finishedAt: null,
    draftTarget: 10,
    coverage: [],
    items: [],
    excluded: [],
    topicCounts: {},
    draftQueue: [
      {
        candidateId: "c1",
        rank: 1,
        headline: newsOnly.headline,
        verificationScore: 4,
        readiness: "needs_recheck",
        reason: PARTIAL_REASON,
      },
    ],
    counts: {
      resultsFound: 0,
      excludedUndated: 0,
      excludedStale: 0,
      duplicatesRemoved: 0,
      uniqueCandidates: 1,
      processed: 1,
      verified: 0,
      held: 1,
      drafts: 0,
      notProcessed: 0,
      searchesUsed: 0,
      aiCallsUsed: 0,
      pagesAttempted: 0,
      pagesFetched: 0,
      pagesBlocked: 0,
    },
    candidates: [newsOnly],
    drafts: [],
    warnings: [],
    errorCounts: {},
    timings: [],
    shortfallReasons: [],
    error: null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(gemini.draftArticle).mockResolvedValue({
    headline: "Equitas SFB CEO resigns: report",
    summary:
      "The chief executive of Equitas Small Finance Bank has resigned, according to media reports.",
    body: "According to media reports, Equitas Small Finance Bank chief executive P N Vasudevan resigned on October 29. ".repeat(
      8,
    ),
    seoTitle: "Equitas SFB CEO resigns: report",
    seoDescription: "Equitas Small Finance Bank's CEO has resigned, according to media reports.",
    category: "Company announcements",
    tags: ["Equitas SFB", "leadership"],
    claimIdsUsed: ["P1"],
  });
});

describe("drafting steps with partially verified stories", () => {
  it("drafts them with the claim passed as partial (to attribute), never ready, and lists it for the author", async () => {
    const run = makeRun();
    while (!(await draftStep(run, env)));
    const input = vi.mocked(gemini.draftArticle).mock.calls[0]![0];
    expect(input.verifiedClaims).toEqual([]);
    expect(input.partiallyVerifiedClaims).toHaveLength(1);
    expect(input.partiallyVerifiedClaims[0]).toMatchObject({
      id: "P1",
      whyPartial: expect.stringContaining("news reports"),
    });
    expect(input.partiallyVerifiedClaims[0]!.evidence[0]!.passage).toContain("resigned");

    const draft = run.drafts[0]!;
    expect(draft.readiness).toBe("needs_recheck");
    expect(draft.readinessReason).toContain("partially verified");
    expect(draft.missingEvidenceWarnings[0]).toMatch(
      /^Partially verified, check before publishing: Equitas/,
    );
    expect(draft.secondaryEvidenceUrls).toEqual(["https://www.cnbctv18.com/x"]);
    expect(draft.officialEvidenceUrls).toEqual([]);
  });

  it("skips a story with no verified or partially verified claim", async () => {
    const run = makeRun();
    run.candidates = [{ ...newsOnly, claims: [{ ...newsOnly.claims[0]!, status: "unverified" }] }];
    while (!(await draftStep(run, env)));
    expect(gemini.draftArticle).not.toHaveBeenCalled();
    expect(run.draftQueue[0]!.draftError).toContain("no verified or partially verified claims");
  });
});
