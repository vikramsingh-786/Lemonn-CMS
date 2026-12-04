// Verification fixes from the live run of 1 Nov 2026 (0 of 20 stories verified).
import { describe, expect, it } from "vitest";
import { relevantExcerpt } from "@/features/research/extract";
import { checkFigure } from "@/features/research/figures";
import {
  cachedOfficialDomain,
  chooseOfficialDomain,
  domainFromFiling,
} from "@/features/research/official-domains";
import type { ClaimAssessment } from "@/features/research/types";
import { extensionWorthwhile, rollUp } from "@/features/research/verify";
import { candidate } from "./fixtures";

// Quality Power's NSE results filing (31 Oct 2026) reports in Rs. millions; the news said
// "PAT jumps 80% to ₹63.33 crore" (633.27 million, rounded).
const filing =
  "Outcome of Board Meeting held on 31st October 2026. The Financial Results are enclosed as Annexure A. " +
  "Lorem ipsum ".repeat(600) +
  "(Amt in Rs. millions) Consolidated Statement of Profit and Loss … X. Profit for the year (VII-VIII) 633.27 467.24 351.68 1,100.52";

describe("figures written in another unit and rounded", () => {
  it("finds ₹63.33 crore as 633.27 in a table stated in Rs. millions, and the derived 80.1%", () => {
    const figures = ["80.1%", "₹63.33 crore"];
    expect(checkFigure("₹63.33 crore", filing, figures).found).toBe(true);
    expect(checkFigure("80.1%", filing, figures).found).toBe(true); // 633.27 vs 351.68
    expect(checkFigure("₹64.9 crore", filing, []).found).toBe(false);
    expect(checkFigure("₹63.4 crore", filing, []).found).toBe(false); // outside the claim's rounding
  });

  it("allows the reporter's rounding in the same unit", () => {
    const table = "(Rs. in Crores) Net profit 319.84 327.61";
    expect(checkFigure("₹320 crore", table).found).toBe(true);
    expect(checkFigure("₹322 crore", table).found).toBe(false);
  });

  it("states the document's unit in the excerpt and finds an amount rounded across digits", () => {
    const doc =
      "Board meeting outcome. Consolidated financial results, profit, revenue, quarter, growth, demand. ".repeat(
        80,
      ) +
      "(Amt in Rs. millions) Revenue from operations 2,939.62 2,192.41 " +
      "x ".repeat(2000) +
      "Profit 633.27";
    const ex = relevantExcerpt(
      doc,
      [{ text: "Revenue rose 34.1% to ₹294 crore", figures: ["34.1%", "₹294 crore"] }],
      1500,
    );
    expect(ex).toContain("[Units stated: (Amt in Rs. millions)]");
    expect(ex).toContain("2,939.62"); // ₹294 crore = 2,940 million, printed rounded below it
  });

  it("puts the results table in the matcher's excerpt, not only the cover letter", () => {
    const claim = {
      text: "Quality Power's consolidated profit after tax rose 80.1% to ₹63.33 crore",
      figures: ["80.1%", "₹63.33 crore"],
    };
    expect(relevantExcerpt(filing, [claim], 2000)).toContain("633.27");
  });
});

describe("official websites", () => {
  it("rejects a one-word name's look-alike site unless the model's hint agrees", () => {
    expect(
      chooseOfficialDomain("Navi", ["navi.gg", "shop.navi.gg", "navi.com"], "").domain,
    ).toBeNull();
    expect(chooseOfficialDomain("Navi", ["navi.gg", "navi.com"], "navi.com").domain).toBe(
      "navi.com",
    );
    expect(chooseOfficialDomain("Vega SAS", ["www.vega.com"], "").domain).toBeNull();
  });

  it("never takes a gaming or media domain as a company's site", () => {
    expect(chooseOfficialDomain("Navi Technologies", ["navi.gg"], "navi.gg").domain).toBeNull();
  });

  it("takes a site from a filing only when it is the named company's own", () => {
    const pwFiling =
      "PhysicsWallah Limited. Website: www.pw.live. To: Central Depository Services (India) Limited";
    expect(domainFromFiling(pwFiling, "Central Depository Services (India) Ltd", true)).toBeNull();
    const own = "Bharat Petroleum Corporation Limited. Website: www.bharatpetroleum.in";
    expect(domainFromFiling(own, "Bharat Petroleum Corporation Ltd", true)?.domain).toBe(
      "bharatpetroleum.in",
    );
  });

  it("knows IBBI, SFIO and the depositories", () => {
    expect(cachedOfficialDomain("IBBI")?.domain).toBe("ibbi.gov.in");
    expect(cachedOfficialDomain("Serious Fraud Investigation Office")?.domain).toBe("sfio.gov.in");
    expect(cachedOfficialDomain("Central Depository Services (India) Ltd")?.domain).toBe(
      "cdslindia.com",
    );
  });
});

const claim = (status: ClaimAssessment["status"], materiality: ClaimAssessment["materiality"]) =>
  ({
    id: "k",
    claim: "",
    type: "earnings",
    status,
    materiality,
    authority: "",
    figures: [],
    stage: "not_applicable",
    links: [],
    evidenceUrls: [],
    explanation: "",
    gaps: "",
  }) as ClaimAssessment;

describe("story status and extension", () => {
  it("says 'Core verified' when every high-importance claim is verified", () => {
    const c = candidate({
      claims: [claim("verified", "high"), claim("verified", "high"), claim("unverified", "medium")],
    });
    rollUp(c);
    expect(c.status).toBe("partially_verified");
    expect(c.statusReason).toMatch(/^Core verified: all 2 high-importance/);
  });

  it("verifies more stories while at least one checked story can be drafted", () => {
    const done = (status: "partially_verified" | "unverified", id: string) =>
      candidate({
        id,
        status,
        verificationScore: status === "unverified" ? null : 3,
        claims: [claim(status === "unverified" ? "unverified" : "partially_verified", "high")],
      });
    expect(
      extensionWorthwhile({
        candidates: Array.from({ length: 12 }, (_, i) => done("unverified", `u${i}`)),
      }),
    ).toBe(false); // nothing draftable: an outage or nothing checkable today
    expect(
      extensionWorthwhile({
        candidates: [done("partially_verified", "p"), done("unverified", "u")],
      }),
    ).toBe(true);
  });
});
