// Phase B: the verification report: where each claim was looked for, the deterministic checks
// behind its status, the claim's basis and date, the story's credited source and the pages that
// could not be read. Same Jio Platforms / Reliance filing scenario as company-evidence.test.ts.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EvidenceLink, ExtractedClaim } from "@/features/research/gemini";
import type { ResearchRun } from "@/features/research/types";
import type { ServerEnv } from "@/lib/env";
import { FetchError } from "@/lib/safe-fetch";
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

beforeEach(() => {
  vi.clearAllMocks();
  (globalThis as { __evidencePages?: Map<string, unknown> }).__evidencePages?.clear();
  (globalThis as { __officialDomains?: Map<string, unknown> }).__officialDomains?.clear();
  // clearAllMocks keeps implementations, so reset the company lookup each test.
  vi.mocked(companies.resolveCompany).mockResolvedValue({
    company: null,
    parentName: "Reliance Industries",
  });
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

describe("verification report", () => {
  it("records where each claim was looked for and the checks that confirmed it", async () => {
    vi.mocked(gemini.extractClaims).mockResolvedValue({
      entities: ["Jio Platforms"],
      originalSource: "company press release",
      claims: [claim({ basis: "attributed", eventDate: "Q2 FY27" })],
    });
    const r = run();
    await verifyAll(r);
    const c = r.candidates[0]!;
    expect(c.originalSource).toBe("company press release");
    const a = c.claims[0]!;
    expect(a.status).toBe("verified");
    expect(a).toMatchObject({ basis: "attributed", eventDate: "Q2 FY27" });

    const plan = a.searchPlan!;
    expect(plan[0]).toMatchObject({ source: "Official index (BSE, NSE)", outcome: "nothing" });
    expect(plan.find((s) => s.source === "Exchange filings (BSE, NSE)")).toMatchObject({
      outcome: "found",
    });
    expect(plan.find((s) => s.source === "Company website")).toMatchObject({
      outcome: "found",
    });
    expect(plan.find((s) => s.source === "Company website")!.detail).toContain("jio.com");

    expect(a.calculations!.evidenceUrl).toBe(FILING);
    expect(a.calculations!.results).toContainEqual({
      check: "figure",
      subject: "Rs 6,539 crore",
      passed: true,
      note: "",
    });
    expect(a.calculations!.results.every((x) => x.passed)).toBe(true);
  });

  it("shows the failed figure check behind a partially verified claim", async () => {
    vi.mocked(gemini.extractClaims).mockResolvedValue({
      entities: ["Jio Platforms"],
      claims: [
        claim({
          text: "Jio Platforms' Q2 profit was Rs 7,000 crore",
          figures: ["Rs 7,000 crore"],
        }),
      ],
    });
    const r = run();
    await verifyAll(r);
    const a = r.candidates[0]!.claims[0]!;
    expect(a.status).toBe("partially_verified");
    const figure = a.calculations!.results.find((x) => x.check === "figure")!;
    expect(figure).toMatchObject({ subject: "Rs 7,000 crore", passed: false });
    expect(figure.note).not.toBe("");
  });

  it("never checks an opinion, and says so", async () => {
    vi.mocked(gemini.extractClaims).mockResolvedValue({
      entities: ["Jio Platforms"],
      claims: [
        claim(),
        claim({
          text: "Analysts see Jio Platforms as the group's strongest business",
          basis: "opinion",
          figures: [],
          materiality: "high",
        }),
      ],
    });
    const r = run();
    await verifyAll(r);
    const opinion = r.candidates[0]!.claims[1]!;
    expect(opinion).toMatchObject({ basis: "opinion", materiality: "low", searchPlan: [] });
    expect(opinion.explanation).toMatch(/opinion/i);
    expect(r.candidates[0]!.status).toBe("verified");
  });

  it("a later claim reusing a search says so in its plan", async () => {
    vi.mocked(gemini.extractClaims).mockResolvedValue({
      entities: ["Jio Platforms"],
      claims: [
        claim(),
        claim({
          text: "Jio Platforms' Q2 profit after tax was Rs 6,539 crore",
          materiality: "medium",
        }),
      ],
    });
    const r = run();
    await verifyAll(r);
    const second = r.candidates[0]!.claims[1]!.searchPlan!;
    expect(second.find((s) => s.source === "Exchange filings (BSE, NSE)")!.detail).toMatch(
      /^Same search as an earlier claim/,
    );
  });

  it("keeps the pages it could not read on the story", async () => {
    vi.mocked(safeFetch.fetchApproved).mockImplementation(async (url) => {
      if (url.includes("livemint")) throw new FetchError("timeout", "Timed out");
      return { url, kind: "text", bytes: new TextEncoder().encode(FILING_TEXT) };
    });
    const r = run();
    await verifyAll(r);
    expect(r.candidates[0]!.retrievalFailures).toEqual([
      "Timed out: https://www.livemint.com/companies/jio-q2.html",
    ]);
  });
});
