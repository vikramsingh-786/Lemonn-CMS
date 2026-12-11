import { describe, expect, it } from "vitest";
import { buildDraftQueue } from "@/features/research/draft-score";
import {
  draftBlock,
  eventKeys,
  mainClaim,
  parseEventDate,
  sameEvent,
  STALE_EVENT_DAYS,
} from "@/features/research/event";
import { entryTime, feedDate } from "@/features/research/official-index";
import { clean } from "@/features/research/rank";
import type { ClaimAssessment } from "@/features/research/types";
import { FetchError } from "@/lib/safe-fetch";
import { regulatorTerms, storySearchCap, storyTavily } from "@/features/research/verify";
import { candidate } from "./fixtures";

const claim = (o: Partial<ClaimAssessment>): ClaimAssessment => ({
  id: "k1",
  claim: "",
  type: "other",
  status: "verified",
  materiality: "high",
  authority: "Encube Ethicals Ltd",
  authorityKind: "company",
  figures: [],
  stage: "not_applicable",
  links: [],
  evidenceUrls: [],
  explanation: "",
  gaps: "",
  basis: "fact",
  eventDate: "",
  ...o,
});

// 11 Dec 2026 run: the listing story was drafted about the IPO subscription days earlier.
const listing = candidate({
  id: "enc1",
  headline: "Encube Ethicals shares list at 12% premium over IPO price",
  publishedAt: "2026-12-11T04:00:00.000Z",
  claims: [
    claim({
      id: "enc1-k1",
      claim: "Encube Ethicals shares listed at ₹280, a 12% premium over the IPO price",
      type: "market_movement",
      materiality: "low",
      status: "unverified",
    }),
    claim({
      id: "enc1-k2",
      claim: "The Encube Ethicals IPO was subscribed 81.84 times",
      type: "ipo",
      eventDate: "December 5",
    }),
  ],
});

describe("main claim and draft anchoring (11 Dec 2026 run)", () => {
  it("takes the claim sharing most words with the headline as the main one", () => {
    expect(mainClaim(listing)!.id).toBe("enc1-k1");
  });

  it("prefers the factual claim over a share move on a tie", () => {
    const c = candidate({
      headline: "TVS Motor Q2 profit jumps 52%, shares rise",
      claims: [
        claim({ id: "m", claim: "TVS Motor shares rise", type: "market_movement" }),
        claim({ id: "p", claim: "TVS Motor Q2 profit jumps 52%", type: "earnings" }),
      ],
    });
    expect(mainClaim(c)!.id).toBe("p");
  });

  it("blocks a draft whose headline news is a share move or wasn't confirmed", () => {
    expect(draftBlock(listing)).toMatch(/share-price or market move/);
    const unconfirmed = candidate({
      headline: "RBI hikes repo rate by 25 bps to 5.75%",
      claims: [
        claim({
          claim: "RBI hiked the repo rate by 25 bps to 5.75%",
          type: "regulation",
          status: "unverified",
        }),
        claim({ id: "k2", claim: "The MPC meets six times a year", status: "verified" }),
      ],
    });
    expect(draftBlock(unconfirmed)).toMatch(/was not confirmed/);
  });

  it("blocks an old event retold and allows a fresh, confirmed one", () => {
    const old = candidate({
      headline: "Encube Ethicals IPO subscribed 81.84 times",
      publishedAt: "2026-12-11T04:00:00.000Z",
      claims: [
        claim({
          claim: "Encube Ethicals IPO subscribed 81.84 times",
          type: "ipo",
          eventDate: "December 5",
        }),
      ],
    });
    expect(draftBlock(old)).toMatch(/old news/);
    old.claims[0]!.eventDate = "December 10";
    expect(draftBlock(old)).toBeNull();
    old.claims[0]!.eventDate = "Q2 FY27";
    expect(draftBlock(old)).toBeNull();
  });

  it("reads event dates in the story's year, last year when far ahead", () => {
    const story = Date.parse("2026-12-11T04:00:00Z");
    expect(parseEventDate("on December 5", story)?.toISOString().slice(0, 10)).toBe("2026-12-05");
    expect(parseEventDate("5th Dec, 2026", story)?.toISOString().slice(0, 10)).toBe("2026-12-05");
    expect(parseEventDate("Oct 28", story)?.toISOString().slice(0, 10)).toBe("2026-10-28");
    const jan = Date.parse("2027-01-03T04:00:00Z");
    expect(parseEventDate("December 28", jan)?.toISOString().slice(0, 10)).toBe("2026-12-28");
    expect(parseEventDate("Q2 FY27", story)).toBeNull();
    expect(parseEventDate("on Tuesday", story)).toBeNull();
    expect(STALE_EVENT_DAYS).toBe(3);
  });
});

describe("event-level dedup", () => {
  const tvs = (id: string, headline: string, figure: string) =>
    candidate({
      id,
      headline,
      status: "verified",
      verificationScore: 80,
      claims: [
        claim({
          id: `${id}-k1`,
          claim: headline,
          type: "earnings",
          authority: "TVS Motor Company Limited",
          figures: [figure],
        }),
      ],
    });

  it("keys company events by company and kind; other claims get none", () => {
    expect(eventKeys(tvs("a", "TVS Motor Q2 profit jumps 52%", "52%"))).toEqual([
      "tvs motor company|earnings",
    ]);
    const buyback = candidate({
      headline: "Infosys board approves ₹18,000 crore buyback",
      claims: [
        claim({
          claim: "Infosys board approved a buyback of ₹18,000 crore",
          type: "corporate_action",
          authority: "Infosys Limited",
        }),
      ],
    });
    expect(eventKeys(buyback)).toEqual(["infosys|buyback"]);
    expect(eventKeys(listing)).toEqual([]); // a share move: no event to merge on
  });

  it("keys a regulator's event by its figures, so two reports of one rate hike meet", () => {
    const rbi = (headline: string, text: string, figures: string[]) =>
      candidate({
        headline,
        claims: [
          claim({
            claim: text,
            type: "regulation",
            authority: "Reserve Bank of India",
            authorityKind: "regulator",
            figures,
          }),
        ],
      });
    const a = rbi(
      "RBI hikes repo rate by 25 bps to 5.75%",
      "RBI hiked the repo rate by 25 bps to 5.75%",
      ["25 bps", "5.75%"],
    );
    const b = rbi(
      "RBI raises repo rate to 5.75%",
      "RBI raised the repo rate by 0.25 percentage points to 5.75%",
      ["0.25 percentage points", "5.75%"],
    );
    const other = rbi("RBI cuts CRR by 50 bps", "RBI cut the CRR by 50 bps", ["50 bps"]);
    expect(eventKeys(a)).toContain("reserve bank of india|regulation|25bps");
    expect(sameEvent(eventKeys(a), eventKeys(b))).toBe(true);
    expect(sameEvent(eventKeys(a), eventKeys(other))).toBe(false);
  });

  it("queues one draft per event even when the figures differ", () => {
    const a = tvs("a", "TVS Motor Q2 profit jumps 52% to ₹1,377 crore", "₹1,377 crore");
    const b = tvs("b", "TVS Motor Q2 revenue rises 30% to ₹12,000 crore", "₹12,000 crore");
    a.eventKeys = eventKeys(a);
    b.eventKeys = eventKeys(b);
    const queue = buildDraftQueue([a, b], 10);
    expect(queue.map((q) => q.candidateId)).toEqual(["a"]);
    expect(queue[0]!.sameStory?.map((s) => s.candidateId)).toEqual(["b"]);
  });

  it("never queues a story with a draft block", () => {
    const a = tvs("a", "TVS Motor Q2 profit jumps 52%", "52%");
    a.draftBlock = "old news";
    expect(buildDraftQueue([a], 10)).toEqual([]);
  });
});

describe("Tavily per story, regulator words, SEBI dates and live blogs", () => {
  it("splits the run's searches evenly over the verified places", () => {
    expect(storySearchCap(89, 12)).toBe(7);
    expect(storySearchCap(20, 12)).toBe(4); // never fewer than a main claim needs
    expect(storySearchCap(500, 12)).toBe(10);
    expect(storySearchCap(undefined, 12)).toBe(10);
  });

  it("refuses a story's searches past its share, after the pass's own check", () => {
    let pass = 0;
    const access = storyTavily({ apiKey: "k", spendCall: () => void pass++ }, 2);
    access.spendCall();
    access.spendCall();
    expect(() => access.spendCall()).toThrow(/Tavily skipped: this story's 2 searches/);
    expect(() => access.spendCall()).toThrow(FetchError);
    expect(pass).toBe(2); // refused searches never reach the pass's counter
  });

  it("adds the regulator's own words for a repo rate story", () => {
    expect(regulatorTerms("RBI hikes repo rate by 25 bps")).toContain("monetary policy");
    expect(regulatorTerms("SEBI fines broker ₹5 lakh")).toContain("penalty");
    expect(regulatorTerms("Sensex falls")).toBe("");
  });

  it("reads SEBI's date-only pubDate (every SEBI entry was skipped before)", () => {
    expect(feedDate("26 Oct, 2026 +0530")).toBe("2026-10-25T18:30:00.000Z");
    expect(feedDate("10 Dec, 2026")).toBe("2026-12-09T18:30:00.000Z");
    expect(feedDate("11-Dec-2026 07:46:00")).toBe("2026-12-11T02:16:00.000Z");
  });

  it("dates a date-only SEBI entry when first seen within its day, so the morning run sees it", () => {
    const e = { publishedAt: "2026-12-09T18:30:00.000Z", dateOnly: true }; // 10 Dec, midnight IST
    // Seen at 10:00 IST that day: that time.
    expect(entryTime(e, Date.parse("2026-12-10T04:30:00Z")).toISOString()).toBe(
      "2026-12-10T04:30:00.000Z",
    );
    // Seen the next morning: the end of its own day (inside the 8:30 run's 24-hour window).
    expect(entryTime(e, Date.parse("2026-12-11T02:30:00Z")).toISOString()).toBe(
      "2026-12-10T18:29:00.000Z",
    );
    // A timed entry keeps its time.
    expect(entryTime({ publishedAt: "2026-12-10T04:30:00.000Z" }, Date.now()).toISOString()).toBe(
      "2026-12-10T04:30:00.000Z",
    );
  });

  it("excludes live blogs, not stories that 'go live'", () => {
    const now = Date.parse("2026-12-11T06:00:00Z");
    const window = {
      start: new Date(now - 86_400_000).toISOString(),
      end: new Date(now).toISOString(),
    };
    const base = {
      snippet: "",
      publishedAt: new Date(now - 3_600_000).toISOString(),
      sourceId: "mint-markets",
      publisher: "Mint Markets",
      method: "sitemap" as const,
      topics: [],
    };
    const { excluded, clusters } = clean(
      [
        {
          ...base,
          url: "https://www.livemint.com/1",
          title: "Stock Market LIVE: Sensex, Nifty open higher",
        },
        { ...base, url: "https://www.livemint.com/market/live-blog/2", title: "Sensex today" },
        {
          ...base,
          url: "https://www.livemint.com/3",
          title: "Jio's satellite broadband goes live in Mumbai",
        },
      ],
      window,
    );
    expect(excluded.map((e) => e.detail)).toEqual(["Live blog", "Live blog"]);
    expect(clusters).toHaveLength(1);
  });
});
