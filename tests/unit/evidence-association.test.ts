// LIVE2-01 / LIVE2-03 regression (live run 26677c42, 5 Nov 2026): the results filing was found only
// by the leadership claim's "regulation 30" search, so the profit claim was never matched against it;
// and a group company's page on the shared domain was collected as the authority's official source.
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
const CO = "Acme Motors";
const FILING = "https://nsearchives.nseindia.com/corporate/ACME_05112026130154_Outcome.pdf";
const GROUP_PAGE = "https://www.acme.com/news/acme-holidays-results";
const OWN_PAGE = "https://www.acme.com/news/acme-motors-results";
// A long filing: the results table sits far from the leadership paragraph, beyond one excerpt window.
const FILING_TEXT =
  "ACME MOTORS LIMITED Outcome of Board Meeting. " +
  "Regulatory boilerplate and annexures. ".repeat(250) +
  "Ms. Jane Rao will transition to the role of Chief Sales Officer with effect from 15th April 2027. " +
  "Notes to accounts and other disclosures. ".repeat(250) +
  "(Rs. crores) Profit after tax 1,377.00 1,102.10 912.40 Revenue from operations 12,345.60 11,980.00 9,876.50";

const claim = (o: Partial<ExtractedClaim>): ExtractedClaim => ({
  text: "",
  type: "earnings",
  materiality: "high",
  entities: [CO],
  authority: CO,
  authorityKind: "company",
  figures: [],
  authorityWebsite: "acme.com",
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
        headline: "Acme Motors Q2 results: profit at Rs 1,377 crore",
        url: "https://www.livemint.com/acme.html",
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

beforeEach(() => {
  vi.clearAllMocks();
  (globalThis as { __evidencePages?: Map<string, unknown> }).__evidencePages?.clear();
  (globalThis as { __officialDomains?: Map<string, unknown> }).__officialDomains?.clear();
  vi.mocked(safeFetch.fetchApproved).mockImplementation(async (url) => {
    const text =
      url === FILING
        ? FILING_TEXT
        : url === GROUP_PAGE
          ? "Acme Holidays & Resorts Ltd announces Q2 results. (Rs. crores) PAT 1,377.00 900.00"
          : url === OWN_PAGE
            ? "Acme Motors Limited press release. Results for the quarter were approved by the board today."
            : `<html><p>${"Acme Motors reported its quarterly numbers on Thursday this week. ".repeat(3)}</p></html>`;
    return {
      url,
      kind: url.includes("livemint") ? "html" : "text",
      bytes: new TextEncoder().encode(text),
    };
  });
  vi.mocked(tavily.searchOfficial).mockImplementation(async ({ query, domains }) => {
    // Only the leadership claim's "regulation 30" wording finds the results filing (as in the live run).
    if (domains.includes("nseindia.com"))
      return /regulation 30/.test(query)
        ? [{ url: FILING, title: "Outcome", snippet: "", publishedAt: null }]
        : [];
    if (domains.includes("acme.com"))
      return [
        { url: GROUP_PAGE, title: "Acme Holidays results", snippet: "", publishedAt: null },
        { url: OWN_PAGE, title: "Acme Motors results", snippet: "", publishedAt: null },
      ];
    return [];
  });
  vi.mocked(tavily.searchWeb).mockResolvedValue([
    { url: "https://www.acme.com/", title: "Acme", snippet: "", publishedAt: null },
  ]);
  vi.mocked(gemini.extractClaims).mockResolvedValue({
    entities: [CO],
    claims: [
      claim({ text: "Acme Motors' Q2 profit was Rs 1,377 crore", figures: ["Rs 1,377 crore"] }),
      claim({
        text: "Jane Rao will become Chief Sales Officer from April 15, 2027",
        type: "leadership_change",
        figures: ["April 15, 2027"],
      }),
    ],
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

async function verifyAll(r: ResearchRun) {
  while (!(await verifyStep(r, env)));
}

describe("evidence association and group-company pages", () => {
  it("LIVE2-01: a filing found by one claim's search is excerpted for the story's other claims too", async () => {
    const r = run();
    await verifyAll(r);
    const input = vi.mocked(gemini.matchEvidence).mock.calls[0]![0];
    const filing = input.evidence.find((e) => e.url === FILING)!;
    expect(filing.excerpt).toContain("1,377.00"); // the results table, not only the leadership paragraph
    expect(filing.excerpt).toContain("Jane Rao");
    const [profit, leadership] = r.candidates[0]!.claims;
    expect(profit!.status).toBe("verified");
    expect(leadership!.status).toBe("verified");
  });

  it("LIVE2-03: a group company's page on the shared domain isn't collected; the company's own page is", async () => {
    const r = run();
    await verifyAll(r);
    const urls = r.candidates[0]!.evidence.map((e) => e.url);
    expect(urls).not.toContain(GROUP_PAGE);
    expect(urls).toContain(OWN_PAGE);
  });
});
