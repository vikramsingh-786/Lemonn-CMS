import { describe, expect, it } from "vitest";
import { checkFigure, dateHint, stageSupported } from "@/features/research/figures";

const filing =
  "TVS MOTOR COMPANY LIMITED. Board meeting held on 28.10.2026. Profit After Tax grew by 52% at Rs. 1,377 Crores " +
  "as against Rs. 906 Crores. Revenue increased by 2.5 percentage points. Results for Q2 FY27 (2026-27). " +
  "The record date is 2nd December, 2026. The Board approved the acquisition.";

describe("checkFigure", () => {
  it("matches amounts in the same unit, commas ignored", () => {
    expect(checkFigure("₹1,377 crore", filing).found).toBe(true);
    expect(checkFigure("Rs 1377 cr", filing).found).toBe(true);
  });
  it("matches exact unit conversions (crore ↔ lakh ↔ million)", () => {
    expect(checkFigure("₹1,37,700 lakh", filing).found).toBe(true);
    expect(checkFigure("₹13,770 million", filing).found).toBe(true);
  });
  it("rejects a conflicting figure", () => {
    const r = checkFigure("₹1,219 crore", filing);
    expect(r.found).toBe(false);
    expect(r.note).toContain("1,219");
  });
  it("rejects a number in a different, non-equivalent unit", () => {
    expect(checkFigure("₹1,377 crore", "Profit was Rs 1,377 lakh for the period.").found).toBe(
      false,
    );
  });
  it("accepts a bare table number when the text states the unit once", () => {
    expect(checkFigure("₹4,188 crore", "(Rs. in Crores) Total income 4,188 3,602").found).toBe(
      true,
    );
  });
  it("distinguishes percent from percentage points", () => {
    expect(checkFigure("52%", filing).found).toBe(true);
    expect(checkFigure("2.5 percentage points", filing).found).toBe(true);
    expect(checkFigure("2.5%", filing).found).toBe(false);
  });
  it("matches dates written in other formats", () => {
    expect(checkFigure("October 28, 2026", filing).found).toBe(true); // 28.10.2026
    expect(checkFigure("2 December 2026", filing).found).toBe(true); // 2nd December, 2026
    expect(checkFigure("3 December 2026", filing).found).toBe(false);
  });
  it("matches quarters and fiscal years", () => {
    expect(checkFigure("Q2FY27", filing).found).toBe(true);
    expect(checkFigure("2026-27", filing).found).toBe(true);
    expect(checkFigure("Q3FY27", filing).found).toBe(false);
  });
});

describe("stageSupported", () => {
  it("requires the deal stage words in the official text", () => {
    expect(stageSupported("approved", filing).found).toBe(true);
    expect(stageSupported("completed", filing).found).toBe(false);
    expect(stageSupported("not_applicable", "anything").found).toBe(true);
  });
});

describe("dateHint", () => {
  it("prefers publishedAt, else a month-year in the URL", () => {
    expect(dateHint("https://x/a", "2026-10-28T00:00:00Z")?.getUTCFullYear()).toBe(2026);
    expect(
      dateHint(
        "https://www.sebi.gov.in/sebi_data/attachdocs/nov-2018/1.pdf",
        null,
      )?.getUTCFullYear(),
    ).toBe(2018);
    expect(dateHint("https://x/no-date.pdf", null)).toBeNull();
    // NSE file names carry the filing date (DDMMYYYYhhmmss).
    expect(
      dateHint(
        "https://nsearchives.nseindia.com/corporate/Indigo1_04112025161321_PR.pdf",
        null,
      )?.toISOString(),
    ).toBe("2025-11-04T00:00:00.000Z");
    // A filing's letter date in its opening lines, both common orders.
    expect(
      dateHint("https://x/a.pdf", null, "7th November 2025 To Listing Department")?.toISOString(),
    ).toBe("2025-11-07T00:00:00.000Z");
    expect(dateHint("https://x/a.pdf", null, "May 29, 2026 IGAL/SECT/5-26/5")?.toISOString()).toBe(
      "2026-05-29T00:00:00.000Z",
    );
    // Dates deep in the body are not the document's date.
    expect(dateHint("https://x/a.pdf", null, "x ".repeat(400) + "7th November 2025")).toBeNull();
  });
});

describe("checkFigure: percent changes reporters compute", () => {
  const filing =
    "Particulars Q2 FY27 Q2 FY26 (Rs. in crore) Net profit 441 195 Revenue 2,206 1,659";
  it("accepts a change that computes from the claim's amount and a value in the same row", () => {
    expect(checkFigure("126 percent", filing, ["Rs 441 crore", "126 percent"]).found).toBe(true);
    expect(checkFigure("33%", filing, ["Rs 2,206 crore", "33%"]).found).toBe(true);
  });
  it("rejects a change that does not compute, or has no amount to compute from", () => {
    expect(checkFigure("140 percent", filing, ["Rs 441 crore", "140 percent"]).found).toBe(false);
    expect(checkFigure("126 percent", filing, ["126 percent"]).found).toBe(false);
  });
  it("only looks next to the amount, not anywhere in a long document", () => {
    const far = "Net profit 441 (Rs. in crore)" + " x".repeat(400) + " 195";
    expect(checkFigure("126 percent", far, ["Rs 441 crore", "126 percent"]).found).toBe(false);
  });
});
