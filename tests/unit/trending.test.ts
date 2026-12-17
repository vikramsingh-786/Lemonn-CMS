// Trending before drafting: Google News coverage and Google Trends order each tier of the queue.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ClaimAssessment, ResearchRun } from "@/features/research/types";
import { candidate } from "./fixtures";

vi.mock("@/lib/safe-fetch", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/safe-fetch")>()),
  fetchApproved: vi.fn(),
}));
const safeFetch = await import("@/lib/safe-fetch");
const { inTrends, measureTrending, publishersIn, trendQuery, trendTitles, TRENDS_BONUS } =
  await import("@/features/research/trending");
const { buildDraftQueue } = await import("@/features/research/draft-score");

const claim = (authority: string, text: string): ClaimAssessment =>
  ({
    id: "k1",
    claim: text,
    type: "ipo",
    status: "verified",
    materiality: "high",
    authority,
    authorityKind: "company",
    figures: [],
    stage: "not_applicable",
    links: [],
    evidence: [],
    explanation: "",
    gaps: "",
    basis: "fact",
  }) as unknown as ClaimAssessment;

const news = (items: [string, string][]) =>
  `<rss><channel>${items
    .map(
      ([title, source]) =>
        `<item><title>${title} - ${source}</title><source url="https://x">${source}</source></item>`,
    )
    .join("")}</channel></rss>`;

describe("measuring how much a story is trending", () => {
  it("names a story by its Gemini-screen subject before claims are extracted", () => {
    const company = candidate({ subject: { name: "Svatantra Microfin", kind: "company" } });
    expect(trendQuery(company)).toBe('"svatantra microfin"');
  });

  const story = candidate({
    id: "s1",
    headline: "Ananya Birla-chaired Svatantra Microfin fixes price band for ₹2,115 crore IPO",
    claims: [claim("Svatantra Microfin Limited", "Svatantra Microfin set its IPO price band")],
  });

  it("asks Google News about the company, or the regulator and its event", () => {
    expect(trendQuery(story)).toBe('"svatantra microfin"');
    const rbi = candidate({
      headline: "RBI issues draft amendment directions on internal grievance redress mechanism",
      claims: [
        {
          ...claim(
            "Reserve Bank of India",
            "RBI issued draft directions on internal grievance redress",
          ),
          authorityKind: "regulator",
          type: "regulation",
        },
      ],
    });
    expect(trendQuery(rbi)).toBe('"reserve bank of india" internal grievance redress');
    expect(trendQuery(candidate({ headline: "Markets close higher", claims: [] }))).toBeNull();
  });

  it("counts distinct publishers, and reads Google Trends titles", () => {
    expect(
      publishersIn(
        news([
          ["Svatantra IPO price band", "CNBC TV18"],
          ["Svatantra IPO opens", "Moneycontrol"],
          ["Svatantra IPO GMP", "Moneycontrol"],
        ]),
      ),
    ).toBe(2);
    const titles = trendTitles(
      "<rss><item><title>svatantra microfin ipo gmp</title></item><item><title><![CDATA[napoli vs milan]]></title></item></rss>",
    );
    expect(titles).toEqual(["svatantra microfin ipo gmp", "napoli vs milan"]);
    expect(inTrends("svatantra microfin", titles)).toBe(true);
    expect(inTrends("infosys", titles)).toBe(false);
  });

  it("stores a score per story, falling back to its own coverage when Google fails", async () => {
    vi.mocked(safeFetch.fetchApproved).mockImplementation(async (url) => {
      if (url.includes("trends.google.com"))
        return {
          url,
          kind: "xml",
          bytes: new TextEncoder().encode(
            "<rss><item><title>svatantra microfin ipo</title></item></rss>",
          ),
        };
      if (url.includes("svatantra"))
        return {
          url,
          kind: "xml",
          bytes: new TextEncoder().encode(
            news([
              ["a", "CNBC TV18"],
              ["b", "Moneycontrol"],
              ["c", "Mint"],
            ]),
          ),
        };
      throw new safeFetch.FetchError("blocked", "blocked");
    });
    const other = candidate({
      id: "s2",
      headline: "Infosys board approves buyback",
      claims: [claim("Infosys Limited", "Infosys approved a buyback")],
      otherReports: [{ title: "x", url: "u", publisher: "p" }] as never,
    });
    const run = { warnings: [], errorCounts: {} } as unknown as ResearchRun;
    expect(await measureTrending(run, [story, other])).toBe(2);
    expect(story.trend).toEqual({
      googlePublishers: 3,
      googleTrends: true,
      score: 3 + TRENDS_BONUS,
    });
    expect(other.trend).toEqual({ googlePublishers: null, googleTrends: false, score: 2 });
    expect(await measureTrending(run, [story, other])).toBe(0); // measured once
  });
  it("asks Google News once more after a short wait when it rate-limits a lookup", async () => {
    vi.useFakeTimers();
    let calls = 0;
    vi.mocked(safeFetch.fetchApproved).mockImplementation(async (url) => {
      if (url.includes("trends.google.com")) throw new safeFetch.FetchError("timeout", "slow");
      if (++calls === 1) throw new safeFetch.FetchError("rate_limit", "rate limited (HTTP 429)");
      return {
        url,
        kind: "xml",
        bytes: new TextEncoder().encode(
          news([
            ["a", "CNBC TV18"],
            ["b", "Mint"],
          ]),
        ),
      };
    });
    const fresh = candidate({
      id: "s3",
      headline: "Infosys board approves buyback",
      claims: [claim("Infosys Limited", "Infosys approved a buyback")],
    });
    const run = { warnings: [], errorCounts: {} } as unknown as ResearchRun;
    const measured = measureTrending(run, [fresh]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await measured).toBe(1);
    vi.useRealTimers();
    expect(fresh.trend?.googlePublishers).toBe(2);
    expect(run.errorCounts).toEqual({});
  });
});

describe("the draft queue's order", () => {
  beforeEach(() => vi.clearAllMocks());
  const make = (id: string, status: "verified" | "partially_verified", score: number) =>
    candidate({
      id,
      headline: `${id} headline`,
      status,
      verificationScore: 10,
      claims: [{ ...claim(`${id} co`, `${id} claim`), status, figures: [`${id}`] }],
      trend: { googlePublishers: score, googleTrends: false, score },
    });

  it("keeps verified stories first, and the most trending first within each tier", () => {
    const queue = buildDraftQueue(
      [
        make("v-low", "verified", 1),
        make("p-high", "partially_verified", 30),
        make("v-high", "verified", 12),
        make("p-low", "partially_verified", 2),
      ],
      8,
    );
    expect(queue.map((q) => q.candidateId)).toEqual(["v-high", "v-low", "p-high", "p-low"]);
    expect(queue[0]!.trend).toBe(12);
  });
});
