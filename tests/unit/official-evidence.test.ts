// A2: verification looks claims up in the official document index (SEBI, RBI; exchange filings
// when enabled) before any web search, and falls back to search when the index misses or fails.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtractedClaim } from "@/features/research/gemini";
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
const index = await import("@/features/research/official-index");
const safeFetch = await import("@/lib/safe-fetch");
const { verifyStep } = await import("@/features/research/verify");

const env: ServerEnv = {
  TAVILY_API_KEY: "t",
  GEMINI_API_KEY: "g",
  GEMINI_MODEL_FAST: "f",
  GEMINI_MODEL_REASONING: "r",
  NEWS_RESEARCH_MAX_VERIFY: 1,
};

const HEADLINE = "SEBI tightens disclosure norms for SME IPOs";
const CIRCULAR = "https://www.sebi.gov.in/legal/circulars/dec-2026/sme-ipo-disclosures_1.html";
const CIRCULAR_TEXT =
  "Securities and Exchange Board of India. Circular dated December 2, 2026. SEBI tightens disclosure norms for SME IPOs: issuers shall disclose the use of proceeds in the offer document.";

const sebiDoc = (
  o: Partial<Awaited<ReturnType<typeof index.findOfficialDocuments>>[number]> = {},
) => ({
  id: "doc-1",
  source: "sebi",
  feed: "sebi",
  externalId: CIRCULAR,
  companyCode: null,
  companyName: null,
  subject: "SEBI tightens disclosure norms for SME IPOs",
  summary: "",
  url: CIRCULAR,
  publishedAt: new Date("2026-12-02T08:00:00Z"),
  text: null,
  textStatus: null,
  fetchedAt: new Date("2026-12-02T08:05:00Z"),
  ...o,
});

const claim: ExtractedClaim = {
  text: "SEBI tightened disclosure norms for SME IPOs",
  type: "regulation",
  materiality: "high",
  entities: ["SEBI"],
  authority: "SEBI",
  authorityKind: "regulator",
  figures: [],
  authorityWebsite: "sebi.gov.in",
  stage: "not_applicable",
};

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
        url: "https://www.livemint.com/market/sebi-sme.html",
        publishedAt: "2026-12-02T10:00:00.000Z",
        topics: ["Regulatory news"],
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

/** Searches restricted to SEBI's own site (the fallback the index should make unnecessary). */
const sebiSearches = () =>
  vi.mocked(tavily.searchOfficial).mock.calls.filter(([q]) => q.domains.includes("sebi.gov.in"));

beforeEach(() => {
  vi.clearAllMocks();
  (globalThis as { __evidencePages?: Map<string, unknown> }).__evidencePages?.clear();
  (globalThis as { __officialDomains?: Map<string, unknown> }).__officialDomains?.clear();
  vi.mocked(safeFetch.fetchApproved).mockImplementation(async (url) => ({
    url,
    kind: url.includes("livemint") ? "html" : "text",
    bytes: new TextEncoder().encode(
      url === CIRCULAR
        ? CIRCULAR_TEXT
        : `<html><p>${"SEBI has tightened the disclosure norms for SME IPOs this week. ".repeat(3)}</p></html>`,
    ),
  }));
  vi.mocked(tavily.searchOfficial).mockImplementation(async ({ domains }) =>
    domains.includes("sebi.gov.in")
      ? [{ url: CIRCULAR, title: "Circular", snippet: "", publishedAt: null }]
      : [],
  );
  vi.mocked(tavily.searchWeb).mockResolvedValue([
    { url: "https://www.sebi.gov.in/", title: "SEBI", snippet: "", publishedAt: null },
  ]);
  vi.mocked(gemini.extractClaims).mockResolvedValue({ entities: ["SEBI"], claims: [claim] });
  vi.mocked(gemini.matchEvidence).mockImplementation(async ({ claims, evidence }) =>
    claims.flatMap((cl) =>
      evidence
        .filter((e) => e.url === CIRCULAR)
        .map((e) => ({
          claimId: cl.id,
          evidenceId: e.id,
          relation: "supports" as const,
          explanation: "The circular states it.",
          unconfirmed: "",
        })),
    ),
  );
});

describe("official document index in verification", () => {
  it("reads the feeds at the start of a pass, confirms from the index without searching SEBI's site, and caches the text", async () => {
    vi.mocked(index.findOfficialDocuments).mockResolvedValue([sebiDoc()]);
    const r = run();
    await verifyAll(r);

    expect(index.pollOfficialFeeds).toHaveBeenCalledTimes(1);
    expect(vi.mocked(index.findOfficialDocuments).mock.calls[0]![0].sources).toEqual(["sebi"]);
    const c = r.candidates[0]!;
    expect(c.claims[0]).toMatchObject({ status: "verified", evidenceUrls: [CIRCULAR] });
    expect(c.evidence.find((e) => e.url === CIRCULAR)).toMatchObject({
      kind: "primary",
      sourceType: "government_regulator",
      retrieval: "page",
    });
    expect(sebiSearches()).toHaveLength(0);
    expect(r.counts.officialIndexHits).toBe(1);
    expect(index.cacheDocumentText).toHaveBeenCalledWith("doc-1", CIRCULAR_TEXT);
  });

  it("uses text already cached on the index entry instead of downloading it again", async () => {
    vi.mocked(index.findOfficialDocuments).mockResolvedValue([sebiDoc({ text: CIRCULAR_TEXT })]);
    const r = run();
    await verifyAll(r);
    expect(r.candidates[0]!.claims[0]!.status).toBe("verified");
    const fetched = vi.mocked(safeFetch.fetchApproved).mock.calls.map(([url]) => url);
    expect(fetched).not.toContain(CIRCULAR);
    expect(index.cacheDocumentText).not.toHaveBeenCalled();
  });

  it("ignores index entries about something else and falls back to searching SEBI's site", async () => {
    vi.mocked(index.findOfficialDocuments).mockResolvedValue([
      sebiDoc({
        id: "doc-2",
        subject: "SEBI order in the matter of a listed company's promoters",
        url: "https://www.sebi.gov.in/enforcement/orders/x.html",
      }),
    ]);
    const r = run();
    await verifyAll(r);
    expect(sebiSearches().length).toBeGreaterThan(0);
    expect(r.counts.officialIndexHits ?? 0).toBe(0);
    expect(r.candidates[0]!.claims[0]!.status).toBe("verified"); // found by the fallback search
  });

  it("keeps verifying through search when the index can't be read", async () => {
    vi.mocked(index.findOfficialDocuments).mockRejectedValue(new Error("database down"));
    const r = run();
    await verifyAll(r);
    expect(r.errorCounts["official-index:unavailable"]).toBe(1);
    expect(sebiSearches().length).toBeGreaterThan(0);
    expect(r.candidates[0]!.status).not.toBe("verification_failed");
  });

  it("reads BSE's copy of a filing when NSE's PDF refuses us, and stops asking NSE", async () => {
    const NSE_PDF = "https://nsearchives.nseindia.com/corporate/INFY_buyback_02122026.pdf";
    const NSE_PDF_2 = "https://nsearchives.nseindia.com/corporate/INFY_outcome_02122026.pdf";
    const BSE_PDF = "https://www.bseindia.com/xml-data/corpfiling/AttachLive/infy-buyback.pdf";
    const BSE_TEXT =
      "Infosys Limited. Outcome of the board meeting held on December 2, 2026: the board approved a buyback of equity shares worth Rs 18,000 crore.";
    const nseDoc = (id: string, url: string, subject: string) =>
      sebiDoc({ id, source: "nse", feed: "nse", url, externalId: url, subject });
    vi.mocked(index.findOfficialDocuments).mockResolvedValue([
      nseDoc("n1", NSE_PDF, "Infosys Limited - Buyback approved by the board"),
      nseDoc("n2", NSE_PDF_2, "Infosys Limited - Outcome of board meeting buyback"),
    ]);
    vi.mocked(safeFetch.fetchApproved).mockImplementation(async (url) => {
      if (url.includes("nsearchives"))
        throw new safeFetch.FetchError("blocked", "access denied (HTTP 403)");
      return {
        url,
        kind: url.endsWith(".pdf") ? "text" : "html",
        bytes: new TextEncoder().encode(
          url === BSE_PDF
            ? BSE_TEXT
            : `<html><p>${"Infosys approved a buyback of shares worth Rs 18,000 crore. ".repeat(3)}</p></html>`,
        ),
      };
    });
    vi.mocked(tavily.searchOfficial).mockImplementation(async ({ domains }) =>
      domains.join(",") === "bseindia.com"
        ? [{ url: BSE_PDF, title: "Infosys Ltd - Outcome", snippet: "", publishedAt: null }]
        : [],
    );
    const buyback: ExtractedClaim = {
      ...claim,
      text: "Infosys's board approved a buyback of shares worth Rs 18,000 crore",
      type: "corporate_action",
      entities: ["Infosys Limited"],
      authority: "Infosys Limited",
      authorityKind: "company",
      authorityWebsite: "infosys.com",
      figures: [],
    };
    vi.mocked(gemini.extractClaims).mockResolvedValue({
      entities: ["Infosys Limited"],
      claims: [buyback],
    });
    vi.mocked(gemini.matchEvidence).mockImplementation(async ({ claims, evidence }) =>
      claims.flatMap((cl) =>
        evidence
          .filter((e) => e.url === BSE_PDF)
          .map((e) => ({
            claimId: cl.id,
            evidenceId: e.id,
            relation: "supports" as const,
            explanation: "The filing states it.",
            unconfirmed: "",
          })),
      ),
    );
    const r = run();
    r.candidates[0]!.headline = "Infosys board approves Rs 18,000 crore buyback";
    await verifyAll(r);

    const fetched = vi.mocked(safeFetch.fetchApproved).mock.calls.map(([url]) => url);
    expect(fetched.filter((u) => u.includes("nsearchives"))).toEqual([NSE_PDF]); // not asked twice
    expect(r.blockedHosts).toEqual({ "nsearchives.nseindia.com": 1 });
    const bseSearch = vi
      .mocked(tavily.searchOfficial)
      .mock.calls.find(([q]) => q.domains.join(",") === "bseindia.com");
    expect(bseSearch![0].query).toMatch(/Infosys Limited .*Buyback approved by the board/);
    expect(fetched).toContain(BSE_PDF);
    expect(r.candidates[0]!.evidence.find((e) => e.url === BSE_PDF)).toMatchObject({
      kind: "primary",
      retrieval: "page",
    });
  });
});
