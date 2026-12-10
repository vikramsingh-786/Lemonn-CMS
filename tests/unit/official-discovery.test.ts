import { describe, expect, it } from "vitest";
import {
  importantAnnouncement,
  isBigCompanyFiling,
  officialItems,
} from "@/features/research/official-discovery";

const window = { start: "2026-12-10T03:00:00.000Z", end: "2026-12-11T03:00:00.000Z" };
const entry = (
  source: "sebi" | "rbi" | "bse" | "nse",
  subject: string,
  at = "2026-12-10T10:00:00.000Z",
  url = `https://example.gov.in/${encodeURIComponent(subject)}`,
) => ({ source, subject, summary: "", url, publishedAt: new Date(at) });

describe("importantAnnouncement: news, not routine filings", () => {
  it("keeps results, orders, deals and policy decisions", () => {
    expect(importantAnnouncement("nse", "Infosys Limited - Financial Results for Q3 FY27")).toBe(
      true,
    );
    expect(importantAnnouncement("bse", "Bagging/Receiving of orders/contracts")).toBe(true);
    expect(importantAnnouncement("rbi", "Monetary Policy Statement, 2026-27")).toBe(true);
    expect(importantAnnouncement("sebi", "SEBI Board Meeting")).toBe(true);
  });

  it("drops routine filings and notices", () => {
    expect(importantAnnouncement("nse", "Closure of Trading Window")).toBe(false);
    expect(importantAnnouncement("bse", "Certificate under Reg. 74 (5)")).toBe(false);
    expect(importantAnnouncement("bse", "Copy of Newspaper Publication")).toBe(false);
    expect(importantAnnouncement("rbi", "Money Market Operations as on December 10, 2026")).toBe(
      false,
    );
    expect(
      importantAnnouncement("rbi", "RBI imposes monetary penalty on The XYZ Co-operative Bank"),
    ).toBe(false);
    expect(importantAnnouncement("sebi", "Adjudication order in respect of Mr. A")).toBe(false);
  });
});

describe("officialItems", () => {
  it("turns important entries in the window into stories, routine ones into off-topic", () => {
    const { items, dropped, coverage } = officialItems(
      [
        entry("rbi", "Monetary Policy Statement, 2026-27"),
        entry("rbi", "Money Market Operations as on December 10, 2026"),
        entry("rbi", "Reserve Bank releases a discussion paper", "2026-12-08T10:00:00.000Z"), // too old
        entry("sebi", "SEBI Board Meeting"),
      ],
      ["sebi", "rbi"],
      window,
    );
    expect(items.map((i) => [i.publisher, i.title, i.method])).toEqual([
      ["SEBI", "SEBI Board Meeting", "official"],
      ["RBI", "Monetary Policy Statement, 2026-27", "official"],
    ]);
    // Every official story has a topic: its wording's, else the source's.
    expect(items.every((i) => i.topics.length > 0)).toBe(true);
    expect(items.find((i) => i.publisher === "SEBI")?.topics).toContain("Regulatory news");
    expect(dropped.map((d) => d.title)).toEqual([
      "Money Market Operations as on December 10, 2026",
    ]);
    expect(coverage).toEqual([
      expect.objectContaining({ sourceId: "official-sebi", method: "official", kept: 1 }),
      expect.objectContaining({
        sourceId: "official-rbi",
        name: "RBI (official)",
        kept: 1,
        offTopic: 1,
        inWindow: 2,
      }),
    ]);
  });

  it("keeps one story per link and names the exchange as publisher", () => {
    const url = "https://nsearchives.nseindia.com/corporate/TCS_10122026.pdf";
    const { items } = officialItems(
      [
        entry("nse", "Tata Consultancy Services Limited - Acquisition", undefined, url),
        entry("nse", "Tata Consultancy Services Limited - Acquisition", undefined, url),
      ],
      ["nse"],
      window,
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ publisher: "NSE", url, topics: expect.any(Array) });
  });
});

describe("big companies only, for the exchanges", () => {
  const big = { symbols: new Set(["INFY", "M&M"]), names: ["infosys", "mahindra and mahindra"] };

  it("knows a big company's filing by its symbol in the file name, or its name in the subject", () => {
    expect(
      isBigCompanyFiling(
        {
          subject: "Outcome of Board Meeting",
          url: "https://nsearchives.nseindia.com/corporate/INFY_10122026.pdf",
        },
        big,
      ),
    ).toBe(true);
    expect(
      isBigCompanyFiling(
        { subject: "Mahindra & Mahindra Limited - Allotment", url: "https://x/y.pdf" },
        big,
      ),
    ).toBe(true);
    expect(
      isBigCompanyFiling(
        {
          subject: "Tiny Infra Ltd - Bagging of orders",
          url: "https://nsearchives.nseindia.com/corporate/TINYINFRA_1.pdf",
        },
        big,
      ),
    ).toBe(false);
    // A name inside another word doesn't count ("infosysx").
    expect(
      isBigCompanyFiling({ subject: "Infosysx Tech - Results", url: "https://x/y.pdf" }, big),
    ).toBe(false);
  });

  it("keeps only big companies' exchange filings; SEBI and RBI are not filtered", () => {
    const { items, coverage } = officialItems(
      [
        entry("nse", "Infosys Limited - Financial Results"),
        entry("nse", "Tiny Infra Ltd - Bagging of orders"),
        entry("rbi", "Monetary Policy Statement, 2026-27"),
      ],
      ["rbi", "nse"],
      window,
      (e) => isBigCompanyFiling(e, big),
    );
    expect(items.map((i) => i.title)).toEqual([
      "Monetary Policy Statement, 2026-27",
      "Infosys Limited - Financial Results",
    ]);
    expect(coverage.find((c) => c.sourceId === "official-nse")).toMatchObject({
      kept: 1,
      offTopic: 1,
    });
  });
});
