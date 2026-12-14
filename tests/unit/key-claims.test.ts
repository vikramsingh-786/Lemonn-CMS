// Fix 2 (Dec 2026): only the key claims (the headline's news + 2) are searched for and decide a
// story; the other claims are matched against what those searches found. And a document on SEBI
// counts as a company's official source only if it names the company.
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
};

const HEADLINE = "Jio Platforms Q2 profit at Rs 6,539 crore";
const FILING = "https://nsearchives.nseindia.com/corporate/RELIANCE_17102026_Outcome.pdf";
const FILING_TEXT =
  "RELIANCE INDUSTRIES LIMITED Outcome of Board Meeting. " +
  "Results of Jio Platforms Limited, a subsidiary. (Rs. crores) Profit after tax 6,539.00 5,445.00 4,987.00 " +
  "Revenue from operations 41,054.00";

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

function run(headline: string, url: string): ResearchRun {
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
        headline,
        url,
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

const supportAll = (url: string) =>
  vi.mocked(gemini.matchEvidence).mockImplementation(async ({ claims, evidence }) => {
    const links: EvidenceLink[] = [];
    for (const cl of claims)
      for (const e of evidence)
        if (e.url === url)
          links.push({
            claimId: cl.id,
            evidenceId: e.id,
            relation: "supports",
            explanation: "",
            unconfirmed: "",
          });
    return links;
  });

beforeEach(() => {
  vi.clearAllMocks();
  (globalThis as { __evidencePages?: Map<string, unknown> }).__evidencePages?.clear();
  (globalThis as { __officialDomains?: Map<string, unknown> }).__officialDomains?.clear();
  vi.mocked(companies.resolveCompany).mockResolvedValue({ company: null, parentName: null });
  vi.mocked(tavily.searchWeb).mockResolvedValue([]);
});

describe("key claims decide the story", () => {
  beforeEach(() => {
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
    vi.mocked(tavily.searchOfficial).mockImplementation(async ({ domains }) =>
      domains.includes("nseindia.com")
        ? [{ url: FILING, title: "Outcome of Board Meeting", snippet: "", publishedAt: null }]
        : [],
    );
    supportAll(FILING);
    vi.mocked(gemini.extractClaims).mockResolvedValue({
      entities: ["Jio Platforms"],
      claims: [
        claim(),
        claim({ text: "Jio Platforms' revenue was Rs 41,054 crore", figures: ["Rs 41,054 crore"] }),
        claim({
          text: "Jio Platforms' profit a year ago was Rs 5,445 crore",
          materiality: "medium",
          figures: ["Rs 5,445 crore"],
        }),
        // Beyond the key three: a background figure and a forecast the filing doesn't hold.
        claim({
          text: "Jio Platforms has 500 million subscribers",
          materiality: "medium",
          figures: ["500 million"],
        }),
        claim({
          text: "Jio Platforms is expected to list at a Rs 10 lakh crore valuation",
          basis: "forecast",
          figures: ["Rs 10 lakh crore"],
        }),
      ],
    });
  });

  it("verifies the story on its key claims; supporting details are judged but don't hold it", async () => {
    const r = run(HEADLINE, "https://www.livemint.com/companies/jio-q2.html");
    await verifyAll(r);
    const c = r.candidates[0]!;
    expect(c.claims.map((a) => !!a.supporting)).toEqual([false, false, false, true, true]);
    expect(c.status).toBe("verified");
    expect(c.statusReason).toMatch(/All 3 key claim/);
    // Matched against the evidence found (no searches of their own), so drafts can use them.
    expect(vi.mocked(gemini.matchEvidence).mock.calls[0]![0].claims).toHaveLength(5);
    expect(c.claims[3]!.status).toBe("partially_verified"); // its figure isn't in the filing
    expect(c.claims[3]!.searchPlan?.at(-1)).toMatchObject({
      source: "Searches",
      outcome: "skipped",
    });
    expect(c.claimCounts.verified).toBe(3);
  });

  it("a forecast is never a key claim, even when it is high materiality", async () => {
    const r = run(HEADLINE, "https://www.livemint.com/companies/jio-q2.html");
    await verifyAll(r);
    const forecast = r.candidates[0]!.claims[4]!;
    expect(forecast.basis).toBe("forecast");
    expect(forecast.supporting).toBe(true);
  });
});

describe("SEBI documents must name the company", () => {
  const OTHER = "https://www.sebi.gov.in/sebi_data/commondocs/nov-2026/Other_Corrigendum_p.pdf";
  const OWN = "https://www.sebi.gov.in/sebi_data/commondocs/dec-2026/Carlsberg_RHP_p.pdf";

  beforeEach(() => {
    vi.mocked(gemini.extractClaims).mockResolvedValue({
      entities: ["Carlsberg India"],
      claims: [
        claim({
          text: "Carlsberg India set its IPO price band at Rs 404-425",
          type: "ipo",
          entities: ["Carlsberg India"],
          authority: "Carlsberg India",
          figures: ["Rs 404-425"],
          authorityWebsite: "carlsbergindia.com",
          stage: "announced",
        }),
      ],
    });
    // SEBI's pages time out: only the snippets are left to judge.
    vi.mocked(safeFetch.fetchApproved).mockImplementation(async (url) => {
      if (url.includes("sebi.gov.in")) throw new Error("timed out");
      return {
        url,
        kind: "html",
        bytes: new TextEncoder().encode(
          `<html><p>${"Carlsberg India set the price band for its IPO this week. ".repeat(3)}</p></html>`,
        ),
      };
    });
    vi.mocked(tavily.searchOfficial).mockResolvedValue([
      {
        url: OTHER,
        title: "Corrigendum to the addendum to the draft red herring prospectus",
        snippet: "NOTICE TO INVESTORS: corrigendum ... of Rs [●] per equity share",
        publishedAt: null,
      },
      {
        url: OWN,
        title: "Red Herring Prospectus",
        snippet: "CARLSBERG INDIA LIMITED initial public offering, price band Rs 404 to Rs 425",
        publishedAt: null,
      },
    ]);
    supportAll(OWN);
  });

  it("drops another issuer's document and keeps the company's own", async () => {
    const r = run(
      "Carlsberg India IPO: price band set at Rs 404-425",
      "https://www.cnbctv18.com/market/carlsberg-ipo.htm",
    );
    await verifyAll(r);
    const urls = r.candidates[0]!.evidence.map((e) => e.url);
    expect(urls).not.toContain(OTHER);
    expect(urls).toContain(OWN);
  });

  it("knows a short name by the company list's full name (SBI = State Bank of India)", async () => {
    vi.mocked(companies.resolveCompany).mockResolvedValue({
      company: { name: "State Bank of India", nseSymbol: "SBIN", domains: [] },
      parentName: null,
    });
    vi.mocked(gemini.extractClaims).mockResolvedValue({
      entities: ["SBI"],
      claims: [
        claim({
          text: "SBI General set its IPO price band at Rs 404-425",
          type: "ipo",
          entities: ["SBI"],
          authority: "SBI",
          figures: ["Rs 404-425"],
          authorityWebsite: "sbi.co.in",
          stage: "announced",
        }),
      ],
    });
    vi.mocked(tavily.searchOfficial).mockResolvedValue([
      {
        url: OWN,
        title: "Red Herring Prospectus",
        snippet: "STATE BANK OF INDIA promoter of the issuer, price band Rs 404 to Rs 425",
        publishedAt: null,
      },
    ]);
    const r = run("SBI General IPO price band at Rs 404-425", "https://www.cnbctv18.com/sbi.htm");
    await verifyAll(r);
    expect(r.candidates[0]!.evidence.map((e) => e.url)).toContain(OWN);
  });
});
