// A3: the company list in verification: a company's official website validated in an earlier
// run is reused (no website search), a newly validated one is remembered, and an unlisted
// subsidiary's claim is checked against its listed parent's exchange filing.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EvidenceLink, ExtractedClaim } from "@/features/research/gemini";
import type { ResearchRun } from "@/features/research/types";
import type { ServerEnv } from "@/lib/env";
import { candidate } from "./fixtures";

vi.mock("@/features/research/gemini", () => ({ extractClaims: vi.fn(), matchEvidence: vi.fn() }));
vi.mock("@/features/research/tavily", () => ({ searchOfficial: vi.fn(), searchWeb: vi.fn() }));
vi.mock("@/features/research/run-store", () => ({
  saveRun: vi.fn(async () => true),
  stepInterrupted: vi.fn(async () => null),
  saveEvidence: vi.fn(async () => {}),
}));
vi.mock("@/features/research/official-index", async (importActual) => ({
  ...(await importActual<typeof import("@/features/research/official-index")>()),
  pollOfficialFeeds: vi.fn(async () => []),
  findOfficialDocuments: vi.fn(async () => []),
  cacheDocumentText: vi.fn(async () => {}),
}));
vi.mock("@/features/research/companies", () => ({
  resolveCompany: vi.fn(async () => ({ company: null, parentName: null })),
  rememberCompanyDomain: vi.fn(async () => {}),
}));
vi.mock("@/lib/safe-fetch", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/safe-fetch")>()),
  fetchApproved: vi.fn(),
}));

const gemini = await import("@/features/research/gemini");
const tavily = await import("@/features/research/tavily");
const companies = await import("@/features/research/companies");
const safeFetch = await import("@/lib/safe-fetch");
const { verifyStep } = await import("@/features/research/verify");

const env: ServerEnv = {
  TAVILY_API_KEY: "t",
  GEMINI_API_KEY: "g",
  GEMINI_MODEL_FAST: "f",
  GEMINI_MODEL_REASONING: "r",
  NEWS_RESEARCH_MAX_VERIFY: 1,
  SIGNUP_ALLOWED_DOMAINS: undefined,
};

const HEADLINE = "Jio Platforms Q2 profit at Rs 6,539 crore";
const FILING = "https://nsearchives.nseindia.com/corporate/RELIANCE_17102026_Outcome.pdf";
// The letterhead (first 3,000 characters) is the parent's; the subsidiary appears only further down.
const FILING_TEXT =
  "RELIANCE INDUSTRIES LIMITED Outcome of Board Meeting. " +
  "Regulatory boilerplate and annexures. ".repeat(100) +
  "Results of Jio Platforms Limited, a subsidiary. (Rs. crores) Profit after tax 6,539.00 5,445.00 4,987.00";

const claim = (o: Partial<ExtractedClaim> = {}): ExtractedClaim => ({
  text: "Jio Platforms' Q2 profit was Rs 6,539 crore",
  type: "earnings",
  materiality: "high",
  entities: ["Jio Platforms"],
  authority: "Jio Platforms",
  authorityKind: "company",
  figures: ["Rs 6,539 crore"],
  authorityWebsite: "jio.com",
  stage: "not_applicable",
  ...o,
});

function run(): ResearchRun {
  return {
    runId: "11111111-2222-3333-4444-555555555555",
    sourceIds: [],
    window: { start: "", end: "" },
    stage: "processing",
    currentStep: "verify",
    stageDetail: "",
    startedAt: "",
    finishedAt: null,
    draftTarget: 10,
    coverage: [],
    items: [],
    excluded: [],
    draftQueue: [],
    topicCounts: {},
    counts: {
      resultsFound: 0,
      excludedUndated: 0,
      excludedStale: 0,
      duplicatesRemoved: 0,
      uniqueCandidates: 1,
      processed: 0,
      verified: 0,
      held: 0,
      drafts: 0,
      notProcessed: 0,
      searchesUsed: 0,
      aiCallsUsed: 0,
      pagesAttempted: 0,
      pagesFetched: 0,
      pagesBlocked: 0,
    },
    candidates: [
      candidate({
        id: "c1",
        headline: HEADLINE,
        url: "https://www.livemint.com/companies/jio-q2.html",
        publishedAt: "2026-12-02T10:00:00.000Z",
        topics: ["Company announcements"],
        verifiable: true,
      }),
    ],
    drafts: [],
    warnings: [],
    errorCounts: {},
    timings: [],
    shortfallReasons: [],
    error: null,
  };
}

async function verifyAll(r: ResearchRun) {
  while (!(await verifyStep(r, env)));
}

const websiteSearches = () =>
  vi.mocked(tavily.searchWeb).mock.calls.filter(([q]) => /official website/.test(q));

beforeEach(() => {
  vi.clearAllMocks();
  (globalThis as { __evidencePages?: Map<string, unknown> }).__evidencePages?.clear();
  (globalThis as { __officialDomains?: Map<string, unknown> }).__officialDomains?.clear();
  // clearAllMocks keeps implementations, so reset the company lookup each test.
  vi.mocked(companies.resolveCompany).mockResolvedValue({ company: null, parentName: null });
  vi.mocked(safeFetch.fetchApproved).mockImplementation(async (url) => ({
    url,
    kind: url.includes("livemint") ? "html" : "text",
    bytes: new TextEncoder().encode(
      url === FILING
        ? FILING_TEXT
        : `<html><p>${"Jio Platforms reported its quarterly profit this week, the company said. ".repeat(3)}</p></html>`,
    ),
  }));
  // The exchange search finds the filing only when asked about the listed parent.
  vi.mocked(tavily.searchOfficial).mockImplementation(async ({ query, domains }) =>
    domains.includes("nseindia.com") && query.startsWith("Reliance Industries")
      ? [{ url: FILING, title: "Outcome of Board Meeting", snippet: "", publishedAt: null }]
      : [],
  );
  vi.mocked(tavily.searchWeb).mockResolvedValue([
    { url: "https://www.jio.com/", title: "Jio", snippet: "", publishedAt: null },
  ]);
  vi.mocked(gemini.extractClaims).mockResolvedValue({
    entities: ["Jio Platforms"],
    claims: [claim()],
  });
  vi.mocked(gemini.matchEvidence).mockImplementation(async ({ claims, evidence }) => {
    const links: EvidenceLink[] = [];
    for (const cl of claims)
      for (const e of evidence)
        if (e.url === FILING)
          links.push({
            claimId: cl.id,
            evidenceId: e.id,
            relation: "supports",
            explanation: "",
            unconfirmed: "",
          });
    return links;
  });
});

describe("company list in verification", () => {
  it("checks an unlisted subsidiary's claim against its listed parent's exchange filing", async () => {
    vi.mocked(companies.resolveCompany).mockResolvedValue({
      company: null,
      parentName: "Reliance Industries",
    });
    const r = run();
    await verifyAll(r);
    const exchangeQueries = vi
      .mocked(tavily.searchOfficial)
      .mock.calls.filter(([q]) => q.domains.includes("nseindia.com"))
      .map(([q]) => q.query);
    expect(exchangeQueries[0]).toBe(`Reliance Industries ${HEADLINE}`);
    const c = r.candidates[0]!;
    expect(c.evidence.find((e) => e.url === FILING)?.sourceType).toBe("official_filing");
    expect(c.claims[0]!.status).toBe("verified");
  });

  it("without the parent link, the parent's filing is not accepted as the subsidiary's", async () => {
    vi.mocked(tavily.searchOfficial).mockImplementation(async ({ domains }) =>
      domains.includes("nseindia.com")
        ? [{ url: FILING, title: "Outcome of Board Meeting", snippet: "", publishedAt: null }]
        : [],
    );
    const r = run();
    await verifyAll(r);
    expect(r.candidates[0]!.evidence.some((e) => e.url === FILING)).toBe(false);
    expect(r.candidates[0]!.claims[0]!.status).not.toBe("verified");
  });

  it("reuses a website the company list already holds instead of searching for it", async () => {
    vi.mocked(companies.resolveCompany).mockResolvedValue({
      company: { name: "Jio Platforms Limited", nseSymbol: null, domains: ["jio.com"] },
      parentName: null,
    });
    const r = run();
    await verifyAll(r);
    expect(websiteSearches()).toHaveLength(0);
    expect(r.candidates[0]!.officialSources[0]).toMatchObject({
      domain: "jio.com",
      status: "validated",
    });
    expect(companies.rememberCompanyDomain).not.toHaveBeenCalled();
  });

  it("remembers a website validated by search", async () => {
    const r = run();
    await verifyAll(r);
    expect(websiteSearches().length).toBeGreaterThan(0);
    expect(companies.rememberCompanyDomain).toHaveBeenCalledWith("Jio Platforms", "jio.com");
  });
});
