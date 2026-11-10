// Step 3: deterministic checks of comparison basis (YoY/QoQ), direction (rose/fell), profit or loss,
// and periods (quarter, half-year, nine months, year), through the gate. Pure: no provider and no
// database is involved (the gate is application code only).
import { describe, expect, it } from "vitest";
import {
  basisAndPeriod,
  checkFigure,
  columnHeader,
  comparisonBasis,
  movementCheck,
  percentDirection,
} from "@/features/research/figures";
import { relevantExcerpt } from "@/features/research/extract";
import type { EvidenceLink, ExtractedClaim } from "@/features/research/gemini";
import type { DomainCheck } from "@/features/research/official-domains";
import { gate } from "@/features/research/verify";
import { candidate, record } from "./fixtures";

type Claim = ExtractedClaim & { id: string };
const MM = "Mahindra & Mahindra";
/** The real M&M Q2 FY27 rows (NSE, 5 Nov 2026) under the filing's column header. */
const HEADER =
  "Particulars Quarter ended 30.09.2026 30.06.2026 30.09.2025 Half year ended 30.09.2026 30.09.2025 Year ended 31.03.2026 ";
const ROWS =
  "1. Income a. Revenue from operations 57,514.98 57,533.44 45,885.40 1,15,048.42 91,321.28 1,97,792.78 " +
  "7. Profit/(loss) after tax (5+6) 5,101.62 3,684.97 4,520.52 8,786.59 7,970.36 15,638.93 " +
  "12. Profit/(loss) for the period attributable to: a) Owners of the company 4,587.88 5,454.54 3,673.32 10,042.42 7,756.64 17,098.85";
const FILING = `MAHINDRA & MAHINDRA LIMITED Outcome of Board Meeting [Units stated: (Rs. crores)] ${HEADER}${ROWS}`;
const NO_HEADER = `MAHINDRA & MAHINDRA LIMITED Outcome of Board Meeting [Units stated: (Rs. crores)] ${ROWS}`;

const domains = new Map<string, DomainCheck>([
  [MM, { entity: MM, domain: "mahindra.com", status: "validated", reason: "" }],
]);

/**
 * The gate's status and explanation for one claim supported (per the model) by `text`, an exchange
 * filing by M&M (the filer's name heads it, as the gate requires of an official filing).
 */
function gateOne(body: string, claimText: string, figures: string[], o: Partial<Claim> = {}) {
  const text = body.includes("MAHINDRA & MAHINDRA") ? body : `MAHINDRA & MAHINDRA LIMITED. ${body}`;
  const cl: Claim = {
    id: "c1-k1",
    text: claimText,
    type: "earnings",
    materiality: "high",
    entities: [MM],
    authority: MM,
    authorityKind: "company",
    figures,
    authorityWebsite: "mahindra.com",
    stage: "not_applicable",
    ...o,
  };
  const c = candidate({
    claims: [
      {
        id: cl.id,
        claim: cl.text,
        type: cl.type,
        status: "unverified",
        materiality: cl.materiality,
        authority: cl.authority,
        figures: cl.figures,
        stage: cl.stage,
        links: [],
        evidenceUrls: [],
        explanation: "",
        gaps: "",
      },
    ],
  });
  const ev = [
    { text, claimIds: new Set([cl.id]), record: record({ id: "c1-e1", organisation: MM }) },
  ];
  const links: EvidenceLink[] = [
    { claimId: cl.id, evidenceId: "c1-e1", relation: "supports", explanation: "", unconfirmed: "" },
  ];
  gate(c, [cl], ev, links, domains);
  return c.claims[0]!;
}

describe("comparison basis: YoY vs QoQ (owners' profit 4,587.88; Q1 5,454.54; Q2 FY26 3,673.32)", () => {
  it("verifies a correct YoY change computed from the year-earlier column", () => {
    const a = gateOne(FILING, "M&M's net profit rose 25% YoY to Rs 4,587.88 crore", [
      "25%",
      "Rs 4,587.88 crore",
    ]);
    expect(a.status).toBe("verified");
  });

  it("verifies a correct QoQ change computed from the previous-quarter column", () => {
    const a = gateOne(FILING, "M&M's net profit fell 16% quarter-on-quarter to Rs 4,587.88 crore", [
      "16%",
      "Rs 4,587.88 crore",
    ]);
    expect(a.status).toBe("verified");
  });

  it("rejects the QoQ change presented as YoY, and the YoY change presented as QoQ", () => {
    const swappedToYoY = gateOne(
      FILING,
      "M&M's net profit fell 16% year-on-year to Rs 4,587.88 crore",
      ["16%", "Rs 4,587.88 crore"],
    );
    expect(swappedToYoY.status).toBe("partially_verified");
    expect(swappedToYoY.explanation).toMatch(/QOQ change in the official figures, not YOY/);
    expect(swappedToYoY.unconfirmedFigures).toEqual(["16%"]);
    const swappedToQoQ = gateOne(
      FILING,
      "M&M's net profit rose 25% sequentially to Rs 4,587.88 crore",
      ["25%", "Rs 4,587.88 crore"],
    );
    expect(swappedToQoQ.status).toBe("partially_verified");
    expect(swappedToQoQ.explanation).toMatch(/YOY change in the official figures, not QOQ/);
  });

  it("does not assume the basis when the text has no column dates (ambiguous evidence)", () => {
    const a = gateOne(NO_HEADER, "M&M's net profit rose 25% YoY to Rs 4,587.88 crore", [
      "25%",
      "Rs 4,587.88 crore",
    ]);
    expect(a.status).toBe("partially_verified");
    expect(a.explanation).toMatch(/does not show which period the comparison value is for/);
  });

  it("keeps verifying a change with no stated basis, as before (live M&M claim)", () => {
    const a = gateOne(
      NO_HEADER,
      "M&M's consolidated net profit rose 25% to Rs 4,587.88 crore from Rs 3,673.32 crore",
      ["25%", "Rs 4,587.88 crore", "Rs 3,673.32 crore"],
    );
    expect(a.status).toBe("verified");
  });

  it("contradicts a printed change labelled with the other basis", () => {
    const text = "Revenue grew 8% q-o-q to Rs 57,514.98 crore. For the quarter ended 30.09.2026.";
    const a = gateOne(text, "Revenue grew 8% year-on-year to Rs 57,514.98 crore", [
      "8%",
      "Rs 57,514.98 crore",
    ]);
    expect(a.status).toBe("conflicting_evidence");
    expect(a.explanation).toMatch(/gives 8% as QoQ, the claim as YOY/);
  });

  it("reads the basis a text states", () => {
    expect(comparisonBasis("up 12% y-o-y")).toBe("yoy");
    expect(comparisonBasis("compared with the same quarter of the previous year")).toBe("yoy");
    expect(comparisonBasis("up 3% from the previous quarter")).toBe("qoq");
    expect(comparisonBasis("up 3% sequentially")).toBe("qoq");
    expect(comparisonBasis("up 3%")).toBeNull(); // never assumed
    expect(comparisonBasis("up 3% YoY and 1% QoQ")).toBeNull(); // both: not decided here
  });
});

describe("direction: rose vs fell", () => {
  it("rejects a computed change in the wrong direction (profit fell 16% QoQ, claim says rose)", () => {
    const a = gateOne(FILING, "M&M's net profit rose 16% to Rs 4,587.88 crore", [
      "16%",
      "Rs 4,587.88 crore",
    ]);
    expect(a.status).toBe("partially_verified");
    expect(a.explanation).toMatch(/show a fall, not a rise/);
  });

  it("uses 'from ₹X' as the comparison value, so the direction is read the right way round", () => {
    expect(
      gateOne(NO_HEADER, "Profit fell 21% from Rs 4,587.88 crore to Rs 3,673.32 crore", [
        "21%",
        "Rs 4,587.88 crore",
        "Rs 3,673.32 crore",
      ]).status,
    ).toBe("partially_verified"); // the filing's figures are a 25% rise, not a 21% fall
    expect(
      gateOne(NO_HEADER, "Profit rose 25% to Rs 4,587.88 crore from Rs 3,673.32 crore", [
        "25%",
        "Rs 4,587.88 crore",
        "Rs 3,673.32 crore",
      ]).status,
    ).toBe("verified");
  });

  it("contradicts a printed change the official text gives the opposite direction", () => {
    const text =
      "Net profit declined 12% year-on-year to Rs 880 crore in the quarter ended 30.09.2026.";
    const rose = gateOne(text, "Net profit rose 12% to Rs 880 crore", ["12%", "Rs 880 crore"]);
    expect(rose.status).toBe("conflicting_evidence");
    expect(rose.explanation).toMatch(/says 12% lower, the claim says higher/);
    expect(
      gateOne(text, "Net profit fell 12% to Rs 880 crore", ["12%", "Rs 880 crore"]).status,
    ).toBe("verified");
  });

  it("reads negative values as falls and ignores negated direction words", () => {
    const text =
      "EBITDA margin change: -2.5% for the quarter. Revenue did not decline; it was up 4%.";
    expect(movementCheck("margin rose 2.5%", ["2.5%"], text)).toMatchObject({ contradicts: true });
    expect(movementCheck("margin fell 2.5%", ["2.5%"], text).found).toBe(true);
    expect(movementCheck("revenue rose 4%", ["4%"], text).found).toBe(true);
    expect(percentDirection("a 25% increase in profit", "25")).toBe("up");
    expect(percentDirection("revenue fell 3% while costs rose 25%", "3")).toBe("down");
    expect(percentDirection("revenue fell 3% while costs rose 25%", "25")).toBe("up");
    expect(percentDirection("a stake of 25% in the venture", "25")).toBeNull();
  });

  it("does not contradict when the text gives the percent without a direction (silent)", () => {
    const text = "PAT margin 12% for the quarter ended 30.09.2026. Net profit Rs 880 crore.";
    expect(movementCheck("Net profit rose 12%", ["12%"], text).found).toBe(true);
  });
});

describe("profit vs loss", () => {
  it("contradicts a profit the official text reports as a loss (prose and table)", () => {
    const prose = gateOne(
      "XYZ Ltd reported a net loss of Rs 50 crore for the quarter.",
      "XYZ Ltd reported a net profit of ₹50 crore",
      ["₹50 crore"],
    );
    expect(prose.status).toBe("conflicting_evidence");
    expect(prose.explanation).toMatch(/reports ₹50 crore as a loss, not a profit/);
    const table = "(Rs. in crore) 7. Profit/(loss) after tax (5+6) (50.00) 12.40 31.10";
    expect(gateOne(table, "XYZ posted a profit of ₹50 crore", ["₹50 crore"]).status).toBe(
      "conflicting_evidence",
    );
    expect(gateOne(table, "XYZ posted a loss of ₹50 crore", ["₹50 crore"]).status).toBe("verified");
  });

  it("contradicts a loss the table reports as a profit, and stays silent when no label applies", () => {
    const table = "(Rs. in crore) 7. Profit/(loss) after tax (5+6) 50.00 12.40 31.10";
    expect(gateOne(table, "XYZ posted a loss of ₹50 crore", ["₹50 crore"]).status).toBe(
      "conflicting_evidence",
    );
    // 50.00 is only a revenue figure: a profit/loss label in the previous row doesn't apply to it.
    const otherRow = "(Rs. in crore) 7. Profit after tax 12.40 31.10 8. Revenue 50.00 41.20";
    expect(movementCheck("XYZ posted a loss of ₹50 crore", ["₹50 crore"], otherRow).found).toBe(
      true,
    );
  });

  it("keeps checkFigure itself sign-blind (the gate's movement check decides, with the claim)", () => {
    expect(checkFigure("₹50 crore", "Net profit of Rs 50 crore.").found).toBe(true);
  });
});

describe("periods: quarter, half-year, nine months, financial year", () => {
  const filing = "Results for the quarter and half year ended 30.09.2026 (Rs. crore)";
  it("matches the claim's period, written in words or numbers", () => {
    expect(basisAndPeriod("Q2 FY27 profit rose", filing).found).toBe(true);
    expect(basisAndPeriod("H1 FY27 revenue rose", filing).found).toBe(true);
    expect(basisAndPeriod("Q2 FY27", "for the quarter ended September 30, 2026").found).toBe(true);
    expect(basisAndPeriod("9M FY27 profit", "nine months ended 31st December, 2026").found).toBe(
      true,
    );
    expect(basisAndPeriod("FY27 profit", "for the year ended 31.03.2027").found).toBe(true);
  });

  it("rejects a different period of the same kind", () => {
    expect(basisAndPeriod("Q2 FY27 profit", "for the quarter ended 30.06.2026").note).toMatch(
      /different quarter/,
    );
    expect(basisAndPeriod("H1 FY27 revenue", "half year ended 30.09.2025").note).toMatch(
      /different half-year/,
    );
    expect(basisAndPeriod("FY27 profit", "for the year ended 31.03.2026").note).toMatch(
      /different full year/,
    );
  });

  it("rejects a quarter claim against a text that only states other kinds of period, and vice versa", () => {
    expect(basisAndPeriod("Q2 FY27 profit", "for the half year ended 30.09.2026").note).toMatch(
      /states other periods, not the quarter/,
    );
    expect(basisAndPeriod("H1 FY27 revenue", "for the quarter ended 30.09.2026").note).toMatch(
      /not the half-year/,
    );
  });

  it("reads every column date of a header, and stays silent on stacked headers or no periods", () => {
    expect(basisAndPeriod("Q1 FY27 profit", HEADER).found).toBe(true); // 30.06.2026 is a column
    const stacked = "Quarter ended Half year ended Year ended 30.09.2026 30.06.2026 30.09.2025";
    expect(basisAndPeriod("Q2 FY27 profit", stacked).found).toBe(true);
    expect(basisAndPeriod("Q2 FY27 profit", "Results table (Rs. crores)").found).toBe(true);
  });

  it("a period mismatch is unsupported, never a contradiction", () => {
    const a = gateOne(
      "Net profit Rs 880 crore for the quarter ended 30.06.2026.",
      "Q2 FY27 net profit was Rs 880 crore",
      ["Rs 880 crore"],
    );
    expect(a.status).toBe("partially_verified");
  });
});

describe("values, units and currency stay as strict as before", () => {
  it("verifies across units and rejects another currency", () => {
    expect(
      gateOne(FILING, "Profit rose 25% YoY to ₹45,878.8 million", ["25%", "₹45,878.8 million"])
        .status,
    ).toBe("verified"); // 4,587.88 crore = 45,878.8 million
    expect(gateOne(FILING, "Profit was $4,587.88 crore", ["$4,587.88 crore"]).status).toBe(
      "partially_verified",
    );
  });

  it("negated deal stages still don't confirm the stage", () => {
    const a = gateOne(
      "The scheme of amalgamation has not yet been approved by NCLT.",
      "NCLT approved the merger",
      [],
      { type: "corporate_action", stage: "approved" },
    );
    expect(a.status).toBe("partially_verified");
  });

  it("missing evidence stays unsupported, not contradicted", () => {
    const a = gateOne(
      "Board meeting outcome: dividend declared.",
      "Net profit rose 12% to Rs 880 crore",
      ["12%", "Rs 880 crore"],
    );
    expect(a.status).toBe("partially_verified");
  });
});

describe("the excerpt keeps the table's column dates", () => {
  it("states the header first, so the basis can be checked in a long filing", () => {
    const long = `${"Cover letter text. ".repeat(40)}(Rs. in crore) ${HEADER}${" Notes. ".repeat(900)}${ROWS}`;
    const excerpt = relevantExcerpt(
      long,
      [{ text: "net profit rose 25% YoY", figures: ["Rs 4,587.88 crore"] }],
      6000,
    );
    expect(excerpt).toContain("[Columns: ");
    expect(columnHeader(excerpt)?.dates).toHaveLength(6);
    const a = gateOne(excerpt, "M&M's net profit rose 25% YoY to Rs 4,587.88 crore", [
      "25%",
      "Rs 4,587.88 crore",
    ]);
    expect(a.status).toBe("verified");
  });
});
