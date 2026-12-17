import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExtractedClaim } from "@/features/research/gemini";
import type { ResearchRun } from "@/features/research/types";
import type { ServerEnv } from "@/lib/env";
import { candidate } from "./fixtures";

vi.mock("@/features/research/gemini", () => ({
  extractClaims: vi.fn(),
  matchEvidence: vi.fn(),
  findDuplicateStories: vi.fn(async () => []),
}));
vi.mock("@/features/research/draft-dedup", async (importActual) => ({
  ...(await importActual<typeof import("@/features/research/draft-dedup")>()),
  recentArticles: vi.fn(async () => []),
}));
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
vi.mock("@/features/research/background", () => ({ tavilyUsedThisMonth: vi.fn(async () => 0) }));
vi.mock("@/lib/safe-fetch", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/safe-fetch")>()),
  fetchApproved: vi.fn(),
}));

const gemini = await import("@/features/research/gemini");
const tavily = await import("@/features/research/tavily");
const store = await import("@/features/research/run-store");
const safeFetch = await import("@/lib/safe-fetch");
const { verifyStep } = await import("@/features/research/verify");
const { prepareVerificationRetry } = await import("@/features/research/pipeline");

/** Runs verification steps until the pass is finished (what the dashboard's step loop does). */
async function verifyAll(run: ResearchRun, e: ServerEnv = env) {
  while (!(await verifyStep(run, e)));
}

const env: ServerEnv = {
  TAVILY_API_KEY: "t",
  GEMINI_API_KEY: "g",
  GEMINI_MODEL_FAST: "fast",
  GEMINI_MODEL_REASONING: "reason",
  NEWS_RESEARCH_MAX_VERIFY: 3,
};

const COMPANIES = { c1: "TVS Motor Company", c2: "Meesho", c3: "Info Edge" } as const;
const filingUrl = (id: string) =>
  `https://www.bseindia.com/xml-data/corpfiling/AttachLive/${id}.pdf`;
const filingText = (name: string) =>
  `${name.toUpperCase()} LIMITED Website: www.${name.split(" ")[0]!.toLowerCase()}.com Outcome of board meeting. ` +
  "Profit After Tax grew by 52% at Rs. 1,377 Crores in Q2 FY27.";

const claimFor = (name: string): ExtractedClaim => ({
  text: `${name} Q2 profit rose 52% to ₹1,377 crore`,
  type: "earnings",
  materiality: "high",
  entities: [name],
  authority: name,
  authorityKind: "company",
  figures: ["52%", "₹1,377 crore"],
  authorityWebsite: "",
  stage: "not_applicable",
});

function makeRun(): ResearchRun {
  const candidates = (Object.keys(COMPANIES) as (keyof typeof COMPANIES)[]).map((id, i) =>
    candidate({
      id,
      rank: i + 1,
      score: 10 - i,
      headline: `${COMPANIES[id]} Q2 results`,
      url: `https://www.livemint.com/${id}.html`,
    }),
  );
  return {
    runId: "11111111-2222-3333-4444-555555555555",
    sourceIds: [],
    window: { start: "", end: "" },
    stage: "ranking",
    currentStep: "rank",
    stageDetail: "",
    startedAt: new Date().toISOString(),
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
      uniqueCandidates: 3,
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
    candidates,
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
    const text = url.includes("livemint")
      ? `<html><p>${"The company reported strong quarterly numbers this season. ".repeat(3)}</p></html>`
      : filingText(
          Object.values(COMPANIES).find((n) =>
            url.includes(
              Object.keys(COMPANIES).find((k) => COMPANIES[k as keyof typeof COMPANIES] === n)!,
            ),
          )!,
        );
    return {
      url,
      kind: url.includes("livemint") ? "html" : "text",
      bytes: new TextEncoder().encode(text),
    };
  });
  vi.mocked(tavily.searchOfficial).mockImplementation(async ({ query, domains }) => {
    if (!domains.includes("bseindia.com")) return [];
    const id = (Object.keys(COMPANIES) as (keyof typeof COMPANIES)[]).find((k) =>
      query.startsWith(COMPANIES[k]),
    )!;
    return [
      { url: filingUrl(id), title: "Outcome of board meeting", snippet: "", publishedAt: null },
    ];
  });
  vi.mocked(tavily.searchWeb).mockResolvedValue([]);
  vi.mocked(gemini.extractClaims).mockImplementation(async ({ headline }) => {
    const name = Object.values(COMPANIES).find((n) => headline.startsWith(n))!;
    if (name === "Meesho")
      throw new (await import("@/lib/safe-fetch")).FetchError("timeout", "Gemini timed out");
    return { entities: [name], claims: [claimFor(name)] };
  });
  vi.mocked(gemini.matchEvidence).mockImplementation(async ({ claims, evidence }) =>
    claims.map((cl) => ({
      claimId: cl.id,
      evidenceId: evidence[0]!.id,
      relation: "supports" as const,
      explanation: "PAT Rs 1,377 Crores",
      unconfirmed: "",
    })),
  );
});

describe("an official story's own document (RBI, SEBI, exchange feeds)", () => {
  const url = "https://www.rbi.org.in/Scripts/BS_PressReleaseDisplay.aspx?prid=61234";
  const release =
    "The Reserve Bank of India has cancelled the Certificate of Registration of 36 NBFCs under the powers conferred on it. ".repeat(
      4,
    );

  it("is the evidence, from the feed's own text when the page won't load, with no search", async () => {
    const officialIndex = await import("@/features/research/official-index");
    vi.mocked(safeFetch.fetchApproved).mockRejectedValue(
      new safeFetch.FetchError("timeout", "timed out"),
    );
    vi.mocked(officialIndex.findOfficialDocuments).mockImplementation(async (q) =>
      q.url === url
        ? [
            {
              id: "d1",
              source: "rbi",
              feed: "rbi-press",
              externalId: "61234",
              companyCode: null,
              companyName: null,
              subject: "RBI cancels Certificate of Registration of 36 NBFCs",
              summary: release,
              url,
              publishedAt: new Date(),
              text: null,
              textStatus: null,
              createdAt: new Date(),
            } as never,
          ]
        : [],
    );
    vi.mocked(gemini.extractClaims).mockResolvedValue({
      entities: ["Reserve Bank of India"],
      claims: [
        {
          text: "RBI cancelled the Certificate of Registration of 36 NBFCs",
          type: "regulation",
          materiality: "high",
          entities: ["Reserve Bank of India"],
          authority: "Reserve Bank of India",
          authorityKind: "regulator",
          figures: ["36"],
          authorityWebsite: "",
          stage: "not_applicable",
        },
      ],
    });
    const run = makeRun();
    run.candidates = [
      candidate({
        id: "r1",
        rank: 1,
        publisher: "RBI",
        headline: "RBI cancels Certificate of Registration of 36 NBFCs",
        url,
      }),
    ];
    await verifyAll(run, { ...env, NEWS_RESEARCH_MAX_VERIFY: 1 });
    const c = run.candidates[0]!;
    // The claims came from the release itself, not the headline alone.
    expect(vi.mocked(gemini.extractClaims).mock.calls[0]![0].text).toContain("under the powers");
    expect(c.evidence.find((e) => e.url === url)).toMatchObject({
      kind: "primary",
      retrieval: "page",
    });
    expect(c.status).toBe("verified");
    // Neither an official search nor the news cross-check was needed.
    expect(tavily.searchOfficial).not.toHaveBeenCalled();
  });

  it("keeps checking official stories towards the minimum after the run's searches are used", async () => {
    const officialIndex = await import("@/features/research/official-index");
    vi.mocked(officialIndex.findOfficialDocuments).mockImplementation(async (q) =>
      q.url === url
        ? [
            {
              id: "d1",
              source: "rbi",
              url,
              subject: "RBI cancels Certificate of Registration of 36 NBFCs",
              summary: release,
              publishedAt: new Date(),
              text: release,
            } as never,
          ]
        : [],
    );
    vi.mocked(gemini.extractClaims).mockImplementation(async ({ headline }) =>
      headline.startsWith("RBI")
        ? {
            entities: ["Reserve Bank of India"],
            claims: [
              {
                text: "RBI cancelled the Certificate of Registration of 36 NBFCs",
                type: "regulation",
                materiality: "high",
                entities: ["Reserve Bank of India"],
                authority: "Reserve Bank of India",
                authorityKind: "regulator",
                figures: ["36"],
                authorityWebsite: "",
                stage: "not_applicable",
              },
            ],
          }
        : { entities: [], claims: [claimFor("TVS Motor Company")] },
    );
    const run = makeRun();
    run.candidates = [
      candidate({
        id: "n1",
        rank: 1,
        headline: "TVS Motor Company Q2 results",
        url: "https://www.livemint.com/n1.html",
      }),
      candidate({
        id: "n2",
        rank: 2,
        headline: "TVS Motor Company Q2 results again",
        url: "https://www.livemint.com/n2.html",
      }),
      candidate({
        id: "r1",
        rank: 3,
        publisher: "RBI",
        headline: "RBI cancels Certificate of Registration of 36 NBFCs",
        url,
      }),
    ];
    // A monthly budget already used: this run gets no searches at all.
    await verifyAll(run, { ...env, NEWS_RESEARCH_MAX_VERIFY: 1, TAVILY_MONTHLY_LIMIT: 1 });
    const status = Object.fromEntries(run.candidates.map((c) => [c.id, c.status]));
    expect(status.r1).toBe("verified"); // checked from its own document, no search
    expect(status.n2).toBe("not_processed"); // a news story isn't checked without searches
  });
});

describe("the draft minimum", () => {
  it("goes on down the list below the minimum even when nothing checked so far passed", async () => {
    const run = makeRun();
    // Meesho (fails) is first: before, a pass stopped there with nothing verified.
    run.candidates = [run.candidates[1]!, run.candidates[0]!, run.candidates[2]!].map((c, i) => ({
      ...c,
      rank: i + 1,
      score: 10 - i,
    }));
    await verifyAll(run, { ...env, NEWS_RESEARCH_MAX_VERIFY: 1 });
    const status = Object.fromEntries(run.candidates.map((c) => [c.id, c.status]));
    expect(status).toEqual({ c2: "verification_failed", c1: "verified", c3: "verified" });
  });
  it("checks a story Gemini judged unverifiable only after the others, while below the minimum", async () => {
    const run = makeRun();
    run.candidates[0]!.verifiable = false; // c1 first by rank, but judged unverifiable
    await verifyAll(run, { ...env, NEWS_RESEARCH_MAX_VERIFY: 1 });
    const order = vi.mocked(gemini.extractClaims).mock.calls.map(([s]) => s.headline);
    expect(order[order.length - 1]).toBe(run.candidates[0]!.headline); // checked last
    expect(run.candidates[0]!.status).toBe("verified"); // still a backup towards DRAFT_MIN
  });
});

describe("verification steps (mocked providers)", () => {
  it("doesn't wait on a host again once it timed out in the pass", async () => {
    const original = vi.mocked(safeFetch.fetchApproved).getMockImplementation()!;
    vi.mocked(safeFetch.fetchApproved).mockImplementation(async (url, ...rest) => {
      if (url.includes("livemint")) throw new safeFetch.FetchError("timeout", "timed out");
      return original(url, ...rest);
    });
    const run = makeRun();
    // A fourth livemint.com story, checked in the next batch of three.
    run.candidates.push({
      ...run.candidates[0]!,
      id: "c4",
      rank: 4,
      url: "https://www.livemint.com/c4.html",
    });
    await verifyAll(run, { ...env, NEWS_RESEARCH_MAX_VERIFY: 4 });
    const mint = vi
      .mocked(safeFetch.fetchApproved)
      .mock.calls.filter(([url]) => url.includes("livemint"));
    // The first batch's timeouts mark the host slow: the fourth story's article isn't fetched.
    expect(mint.map(([url]) => url)).not.toContain("https://www.livemint.com/c4.html");
  });

  it("keeps successful stories when another story fails, and never calls a failure false", async () => {
    const run = makeRun();
    await verifyAll(run);
    const status = Object.fromEntries(run.candidates.map((c) => [c.id, c.status]));
    expect(status).toEqual({ c1: "verified", c2: "verification_failed", c3: "verified" });
    expect(run.candidates[1]!.statusReason).toContain("does not mean the story is false");
    expect(run.counts).toMatchObject({ processed: 3, verified: 2, held: 1 });
    expect(run.draftQueue.map((d) => d.candidateId)).toEqual(["c1", "c3"]);
    expect(run.errorCounts["gemini:timeout"]).toBe(1); // counted as Gemini's, not "verification"
    expect(store.saveRun).toHaveBeenCalled(); // persisted after each story
  });

  it("takes the company's website from its own filing (no web search)", async () => {
    const run = makeRun();
    await verifyAll(run);
    expect(run.candidates[0]!.officialSources[0]).toMatchObject({
      domain: "tvs.com",
      reason: expect.stringContaining("own exchange filing"),
    });
    expect(tavily.searchWeb).not.toHaveBeenCalled();
  });

  it("retries only failed stories on the same Run ID, reusing fetched pages", async () => {
    const run = makeRun();
    await verifyAll(run);
    const verifiedClaims = run.candidates[0]!.claims;
    const fetchesBefore = vi.mocked(safeFetch.fetchApproved).mock.calls.length;
    vi.mocked(gemini.extractClaims).mockImplementation(async ({ headline }) => {
      const name = Object.values(COMPANIES).find((n) => headline.startsWith(n))!;
      return { entities: [name], claims: [claimFor(name)] };
    });
    vi.mocked(gemini.extractClaims).mockClear();

    run.stage = "completed";
    expect(prepareVerificationRetry(run, env)).toBeNull();
    await verifyAll(run);
    expect(run.runId).toBe("11111111-2222-3333-4444-555555555555");
    expect(gemini.extractClaims).toHaveBeenCalledTimes(1); // Meesho only
    expect(run.candidates[1]!.status).toBe("verified");
    expect(run.candidates[0]!.claims).toBe(verifiedClaims); // untouched
    expect(run.draftQueue).toHaveLength(3);
    // Meesho's article came from the page cache; only its filing is a new download.
    expect(
      vi.mocked(safeFetch.fetchApproved).mock.calls.length - fetchesBefore,
    ).toBeLessThanOrEqual(1);
  });

  it("searches the news a second time, worded from the main claim, when few outlets reported it", async () => {
    const run = makeRun();
    await verifyAll(run);
    const news = vi
      .mocked(tavily.searchOfficial)
      .mock.calls.map(([q]) => q)
      .filter((q) => q.domains.includes("livemint.com")); // the news sites, not official ones
    // TVS: the headline finds nothing, so the claim's own words are tried too, 5 results each.
    const tvs = news.filter((q) => q.query.startsWith("TVS Motor Company"));
    expect(tvs.map((q) => q.query)).toEqual([
      "TVS Motor Company Q2 results",
      "TVS Motor Company TVS Motor Company Q2 profit rose 52% to ₹1,377 crore",
    ]);
    expect(tvs.every((q) => q.maxResults === 5)).toBe(true);
  });

  it("skips the second news search once two other outlets reported the story", async () => {
    vi.mocked(tavily.searchOfficial).mockImplementation(async ({ query, domains }) => {
      if (!domains.includes("bseindia.com"))
        return query.endsWith("Q2 results")
          ? [
              {
                url: "https://www.business-standard.com/a",
                title: query,
                snippet: "",
                publishedAt: null,
              },
              {
                url: "https://economictimes.indiatimes.com/b",
                title: query,
                snippet: "",
                publishedAt: null,
              },
            ]
          : [];
      const id = (Object.keys(COMPANIES) as (keyof typeof COMPANIES)[]).find((k) =>
        query.startsWith(COMPANIES[k]),
      )!;
      return [
        { url: filingUrl(id), title: "Outcome of board meeting", snippet: "", publishedAt: null },
      ];
    });
    const run = makeRun();
    await verifyAll(run);
    const news = vi
      .mocked(tavily.searchOfficial)
      .mock.calls.map(([q]) => q)
      .filter((q) => q.domains.includes("livemint.com") && q.query.startsWith("TVS Motor Company"))
      .map((q) => q.query);
    expect(news).toEqual(["TVS Motor Company Q2 results"]);
    expect(
      vi.mocked(tavily.searchOfficial).mock.calls.some(([q]) => q.query.includes("profit rose")),
    ).toBe(false);
  });

  it("preserves the ranking and verifies past the limit while fewer than 5 stories pass", async () => {
    const run = makeRun();
    const before = run.candidates.map((c) => [c.id, c.rank, c.score]);
    await verifyAll(run, { ...env, NEWS_RESEARCH_MAX_VERIFY: 1 });
    expect(run.candidates.map((c) => [c.id, c.rank, c.score])).toEqual(before);
    // Limit 1, but only 1 story met the evidence bar, so the next ones were verified too.
    expect(run.candidates.map((c) => c.status)).toEqual([
      "verified",
      "verification_failed",
      "verified",
    ]);
    expect(run.draftQueue.map((d) => d.candidateId)).toEqual(["c1", "c3"]);
  });

  it("sets aside a repeat of one event before its searches, and verifies the next story instead", async () => {
    vi.mocked(gemini.findDuplicateStories).mockResolvedValueOnce([
      { id: "c2", sameAs: "c1", reason: "Same results." },
    ]);
    const run = makeRun();
    await verifyAll(run, { ...env, NEWS_RESEARCH_MAX_VERIFY: 2 });
    expect(gemini.findDuplicateStories).toHaveBeenCalledTimes(1);
    expect(run.candidates.map((c) => c.status)).toEqual([
      "verified",
      "already_covered",
      "verified",
    ]);
    // Meesho's story was never read or searched.
    const read = vi.mocked(gemini.extractClaims).mock.calls.map(([i]) => i.headline);
    expect(read).not.toContain("Meesho Q2 results");
  });

  it("stops at Gemini's first 402 (prepaid credits used up) instead of failing every story", async () => {
    const { FetchError } = await import("@/lib/safe-fetch");
    vi.mocked(gemini.extractClaims).mockRejectedValue(
      new FetchError(
        "payment",
        "Gemini prepaid credits are used up (402): top up in Google AI Studio → Billing, then press Retry",
      ),
    );
    const run = makeRun();
    await verifyAll(run);
    // The stories already in flight see the 402; none after them is tried.
    expect(gemini.extractClaims).toHaveBeenCalledTimes(3);
    expect(run.candidates.every((c) => c.status === "not_processed")).toBe(true);
    expect(run.warnings.join(" ")).toMatch(/stopped early: Gemini prepaid credits are used up/);
    expect(run.errorCounts["gemini:payment"]).toBe(3);
  });

  it("stops searching Tavily for the pass once its plan limit is reached, with one warning", async () => {
    const { FetchError } = await import("@/lib/safe-fetch");
    vi.mocked(tavily.searchOfficial).mockImplementation(async (_q, access) => {
      access.spendCall(); // as the real client does before each request: refused once out
      const e = new FetchError("quota", "Tavily plan limit reached (432)");
      access.onQuota?.(e);
      throw e;
    });
    const run = makeRun();
    await verifyAll(run);
    expect(run.warnings.join(" ")).toMatch(
      /Tavily searches stopped: Tavily's plan limit is reached/,
    );
    // Recorded once; the searches skipped after it are not errors.
    expect(run.errorCounts["tavily:quota"] ?? 0).toBeLessThanOrEqual(1);
  });

  it("stops at the month's Tavily budget, not at an even share of it per run", async () => {
    const background = await import("@/features/research/background");
    vi.mocked(background.tavilyUsedThisMonth).mockResolvedValue(1000);
    const run = makeRun();
    await verifyAll(run, { ...env, TAVILY_MONTHLY_LIMIT: 1000 });
    expect(run.warnings.join(" ")).toMatch(/this month's Tavily budget \(1000 searches/);
    // 40 left with many runs to come in the month: an even share was a couple of searches (the
    // pass stopped verifying almost at once); now this pass may use all 40.
    vi.mocked(background.tavilyUsedThisMonth).mockResolvedValue(960);
    const next = makeRun();
    await verifyAll(next, { ...env, TAVILY_MONTHLY_LIMIT: 1000 });
    expect(next.warnings.join(" ")).not.toMatch(/Tavily/);
  });

  it("skips verification with a warning (stories stay queued) when a key is missing", async () => {
    const run = makeRun();
    await verifyAll(run, { ...env, GEMINI_API_KEY: undefined });
    expect(run.candidates.every((c) => c.status === "queued")).toBe(true);
    expect(run.warnings[0]).toContain("GEMINI_API_KEY");
  });

  it("checks the comparison basis end to end: the excerpt of a long filing keeps its column dates", async () => {
    // A long results filing: header far from the profit row, so only the excerpt reaches the gate.
    // PAT 1,377 (Q2 FY27) vs 1,201 (Q1 FY27) vs 906 (Q2 FY26): +52% YoY, +14.7% QoQ.
    const longFiling =
      "TVS MOTOR COMPANY LIMITED Outcome of board meeting. (Rs. in crore) " +
      "Particulars Quarter ended 30.09.2026 30.06.2026 30.09.2025 Half year ended 30.09.2026 30.09.2025 Year ended 31.03.2026 " +
      "Notes to the results and segment information. ".repeat(250) +
      "Profit after tax 1,377.00 1,201.00 906.00 2,578.00 1,790.00 3,912.00";
    vi.mocked(safeFetch.fetchApproved).mockImplementation(async (url) => ({
      url,
      kind: url.includes("livemint") ? "html" : "text",
      bytes: new TextEncoder().encode(
        url.includes("livemint") ? "<html><p>Quarterly results.</p></html>" : longFiling,
      ),
    }));
    const claimed = (text: string, pct: string) =>
      vi.mocked(gemini.extractClaims).mockImplementation(async () => ({
        entities: ["TVS Motor Company"],
        claims: [{ ...claimFor("TVS Motor Company"), text, figures: [pct, "₹1,377 crore"] }],
      }));

    claimed("TVS Motor Company's net profit rose 52% YoY to ₹1,377 crore", "52%");
    const right = makeRun();
    await verifyAll(right, { ...env, NEWS_RESEARCH_MAX_VERIFY: 1 });
    expect(longFiling.length).toBeGreaterThan(6000); // the excerpt path was taken
    expect(right.candidates[0]!.claims[0]!.status).toBe("verified");

    claimed("TVS Motor Company's net profit rose 15% YoY to ₹1,377 crore", "15%"); // the QoQ change
    const swapped = makeRun();
    await verifyAll(swapped, { ...env, NEWS_RESEARCH_MAX_VERIFY: 1 });
    expect(swapped.candidates[0]!.claims[0]).toMatchObject({
      status: "partially_verified",
      unconfirmedFigures: ["15%"],
    });
  });
});
