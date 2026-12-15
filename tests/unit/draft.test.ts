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
// Real Google News/Trends requests (10s timeout) outlast the 5s test timeout on slow CI networks.
vi.mock("@/features/research/trending", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/research/trending")>()),
  measureTrending: vi.fn(async () => 0),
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
      24,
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

describe("backup stories in the draft queue", () => {
  it("drafts the next queued story when one can't be drafted, up to 5 drafts", async () => {
    const run = makeRun();
    const ids = Array.from({ length: 10 }, (_, i) => `c${i + 1}`);
    run.candidates = ids.map((id, i) => ({
      ...newsOnly,
      id,
      claims:
        i === 0
          ? [{ ...newsOnly.claims[0]!, status: "unverified" }] // can't be drafted
          : newsOnly.claims.map((a) => ({ ...a, id: `${id}-k1` })),
    }));
    run.draftQueue = ids.map((id, i) => ({ ...run.draftQueue[0]!, candidateId: id, rank: i + 1 }));
    while (!(await draftStep(run, env)));
    expect(run.drafts).toHaveLength(5);
    expect(run.drafts.map((d) => d.candidateId)).toEqual(ids.slice(1, 6));
    expect(run.draftQueue[6]!.draftError).toBeUndefined(); // the 7th wasn't needed
  });
});

describe("drafting with verification's warnings, claim basis and dates", () => {
  const FILING =
    "LARSEN & TOUBRO LIMITED Disclosure under Regulation 30. The company has received a Letter of Intent from NHAI for a project worth Rs 2,500 crore. The company expects to sign the contract by March 2027.";
  const story = candidate({
    id: "c1",
    headline: "L&T bags Rs 2,500 crore order from NHAI",
    status: "verified",
    verificationScore: 16,
    claims: [
      {
        id: "c1-k1",
        claim:
          "Larsen & Toubro received a letter of intent from NHAI for a project worth Rs 2,500 crore",
        type: "corporate_action",
        status: "verified",
        materiality: "high",
        authority: "Larsen & Toubro",
        figures: ["Rs 2,500 crore"],
        stage: "not_applicable",
        basis: "fact",
        eventDate: "December 2",
        links: [{ evidenceId: "c1-e1", relation: "supports" }],
        evidenceUrls: [],
        explanation: "",
        gaps: "",
      },
      {
        id: "c1-k2",
        claim: "Larsen & Toubro expects to sign the contract by March 2027",
        type: "corporate_action",
        status: "verified",
        materiality: "medium",
        authority: "Larsen & Toubro",
        figures: ["March 2027"],
        stage: "not_applicable",
        basis: "forecast",
        links: [{ evidenceId: "c1-e1", relation: "supports" }],
        evidenceUrls: [],
        explanation: "",
        gaps: "",
      },
    ],
    evidence: [
      record({
        id: "c1-e1",
        organisation: "Larsen & Toubro",
        url: "https://nsearchives.nseindia.com/corporate/LT.pdf",
        publisher: "nseindia.com",
      }),
    ],
    flags: [
      {
        kind: "order_not_confirmed",
        note: "The story reports an order, but the official source describes only a letter of intent or lowest-bidder (L1) status.",
      },
    ],
  });
  const lnt = (): ResearchRun => ({
    ...makeRun(),
    candidates: [structuredClone(story)],
    draftQueue: [
      {
        candidateId: "c1",
        rank: 1,
        headline: story.headline,
        verificationScore: 16,
        readiness: "ready_for_review",
        reason: "All material claims verified by official sources.",
      },
    ],
  });
  const sentence =
    "NHAI has issued a letter of intent to Larsen & Toubro for a Rs 2,500 crore project, the company told the exchanges in a filing.";
  // Inside the body's word range (DRAFT_LIMITS), in the body format, with the 5 key takeaways and
  // 5 FAQs the prompt asks for.
  const sections = [
    "What happened",
    "Key details",
    "Background",
    "Why it matters",
    "What it means for investors",
    "What's next",
  ]
    .map((h) => `## ${h}\n\n${sentence} ${sentence}`)
    .join("\n\n");
  const body = `${sentence} ${sentence}\n\n${sections}\n\n## Key takeaways\n\n${`- ${sentence}\n`.repeat(5)}\n## FAQs\n\n${[
    "What did NHAI issue?",
    "Who received it?",
    "How large is the project?",
    "Where was this disclosed?",
    "Is it a confirmed order?",
  ]
    .map((q) => `### ${q}\n\n${sentence}`)
    .join("\n\n")}`;

  beforeEach(async () => {
    const store = await import("@/features/research/run-store");
    vi.mocked(store.loadEvidence).mockResolvedValue({
      "c1-e1": { text: FILING, organisation: "Larsen & Toubro", url: "u" },
    });
    vi.mocked(gemini.draftArticle).mockResolvedValue({
      headline: "L&T receives letter of intent from NHAI for Rs 2,500 crore project",
      summary: "Larsen & Toubro has received a letter of intent from NHAI.",
      body,
      seoTitle: "L&T receives NHAI letter of intent",
      seoDescription: "Larsen & Toubro has received a letter of intent from NHAI.",
      category: "Company announcements",
      tags: ["L&T", "NHAI"],
      claimIdsUsed: ["K1", "K2"],
    });
  });

  it("passes the warnings, each claim's basis and date to the model", async () => {
    const run = lnt();
    while (!(await draftStep(run, env)));
    const input = vi.mocked(gemini.draftArticle).mock.calls[0]![0];
    expect(input.warnings).toEqual([story.flags![0]!.note]);
    expect(input.verifiedClaims.map((k) => [k.basis, k.eventDate])).toEqual([
      ["fact", "December 2"],
      ["forecast", ""],
    ]);
  });

  it("never marks a story with warnings ready, and lists the warning for the editor", async () => {
    const run = lnt();
    while (!(await draftStep(run, env)));
    const draft = run.drafts[0]!;
    expect(draft.checks.every((x) => x.passed)).toBe(true);
    expect(draft.readiness).toBe("needs_recheck");
    expect(draft.readinessReason).toContain("1 warning");
    expect(draft.missingEvidenceWarnings[0]).toBe(`Verification warning: ${story.flags![0]!.note}`);
  });

  it("without warnings the same story is ready for review", async () => {
    const run = lnt();
    delete run.candidates[0]!.flags;
    while (!(await draftStep(run, env)));
    expect(run.drafts[0]!.readiness).toBe("ready_for_review");
  });

  it("drafts once more when a section or an FAQ answer is missing, and keeps the full draft", async () => {
    const holed = body
      .replace(/## Background\n\n[^\n]+/, "## Background")
      .replace(/(### Who received it\?)\n\n[^\n]+/, "$1");
    const first = { ...(await gemini.draftArticle({} as never, {} as never)), body: holed };
    vi.mocked(gemini.draftArticle).mockClear();
    vi.mocked(gemini.draftArticle).mockResolvedValueOnce(first);
    const run = lnt();
    while (!(await draftStep(run, env)));
    const calls = vi.mocked(gemini.draftArticle).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[1]![0].formatProblems).toEqual([
      "empty sections: Background",
      "1 FAQ question without an answer",
    ]);
    expect(run.drafts[0]!.body).toBe(body);
  });

  it("fails the no-hype check on a superlative the evidence doesn't use", async () => {
    vi.mocked(gemini.draftArticle).mockResolvedValueOnce({
      headline: "L&T receives its biggest letter of intent from NHAI",
      summary: "Larsen & Toubro has received a letter of intent from NHAI.",
      body,
      seoTitle: "L&T receives NHAI letter of intent",
      seoDescription: "Larsen & Toubro has received a letter of intent from NHAI.",
      category: "Company announcements",
      tags: ["L&T", "NHAI"],
      claimIdsUsed: ["K1"],
    });
    const run = lnt();
    delete run.candidates[0]!.flags;
    while (!(await draftStep(run, env)));
    const hype = run.drafts[0]!.checks.find((x) => x.check === "no_hype")!;
    expect(hype).toMatchObject({ passed: false, note: expect.stringContaining('"biggest"') });
    expect(run.drafts[0]!.readiness).toBe("needs_recheck");
  });
});
