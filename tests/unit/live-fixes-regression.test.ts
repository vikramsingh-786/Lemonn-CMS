// Regression tests for the fixes of bugs found in the live run (BUG-20…24), using text from the
// real M&M Q2 FY27 NSE filing and the live SEBI draft (run 6e3e03e0, 2026-11-05).
import { describe, expect, it } from "vitest";
import { claimFacts, runDraftChecks, untraceableSentences } from "@/features/research/draft-checks";
import { basisAndPeriod, stageSupported } from "@/features/research/figures";
import { namesOrganisationExactly } from "@/features/research/extract";
import type { EvidenceLink, ExtractedClaim } from "@/features/research/gemini";
import type { DomainCheck } from "@/features/research/official-domains";
import { figuresToCheck, gate } from "@/features/research/verify";
import { candidate, record } from "./fixtures";

type Claim = ExtractedClaim & { id: string };
const MM = "Mahindra & Mahindra";
/** Excerpt of the passage the matcher saw (NSE, Outcome of Board Meeting, 5 Nov 2026). */
const MM_FILING =
  "MAHINDRA & MAHINDRA LIMITED Outcome of Board Meeting [Units stated: (Rs. crores)] " +
  "1. Income a. Revenue from operations 57,514.98 57,533.44 45,885.40 1,15,048.42 91,321.28 1,97,792.78 " +
  "7. Profit/(loss) after tax (5+6) 5,101.62 3,684.97 4,520.52 8,786.59 7,970.36 15,638.93 " +
  "12. Profit/(loss) for the period attributable to: a) Owners of the company 4,587.88 5,454.54 3,673.32 10,042.42 7,756.64 17,098.85";

const claim = (o: Partial<Claim>): Claim => ({
  id: "c1-k1",
  text: "",
  type: "earnings",
  materiality: "high",
  entities: [MM],
  authority: MM,
  authorityKind: "company",
  figures: [],
  authorityWebsite: "mahindra.com",
  stage: "not_applicable",
  ...o,
});
const domains = new Map<string, DomainCheck>([
  [MM, { entity: MM, domain: "mahindra.com", status: "validated", reason: "" }],
]);

function gateOne(cl: Claim, text: string, rec: Parameters<typeof record>[0] = {}) {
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
    { text, claimIds: new Set([cl.id]), record: record({ id: "c1-e1", organisation: MM, ...rec }) },
  ];
  const links: EvidenceLink[] = [
    { claimId: cl.id, evidenceId: "c1-e1", relation: "supports", explanation: "", unconfirmed: "" },
  ];
  gate(c, [cl], ev, links, domains);
  return c.claims[0]!;
}

describe("live M&M claims through the fixed gate", () => {
  it("still verifies the true consolidated profit claim (4,587.88 vs 3,673.32, +25%)", () => {
    const a = gateOne(
      claim({
        text: "M&M's consolidated net profit rose 25% to Rs 4,587.88 crore from Rs 3,673.32 crore",
        figures: ["25%", "Rs 4,587.88 crore", "Rs 3,673.32 crore"],
      }),
      MM_FILING,
    );
    expect(a.status).toBe("verified");
  });
  it("BUG-20: ET's wrong 12.15% (true 12.85%) stays partial and is recorded as unconfirmed", () => {
    const a = gateOne(
      claim({
        text: "On a standalone basis, net profit rose 12.15% to Rs 5,102 crore from Rs 4,521 crore",
        figures: ["12.15%", "Rs 5,102 crore", "Rs 4,521 crore"],
      }),
      MM_FILING,
    );
    expect(a.status).toBe("partially_verified");
    expect(a.unconfirmedFigures).toEqual(["12.15%"]);
  });
});

describe("BUG-20: unconfirmed figures may not appear in drafts or articles", () => {
  const partial = {
    claim: "Standalone net profit rose 12.15% to Rs 5,102 crore",
    figures: ["12.15%", "Rs 5,102 crore"],
    unconfirmedFigures: ["12.15%"],
  };
  it("claimFacts drops the unconfirmed figure but keeps the confirmed ones", () => {
    const facts = claimFacts(partial);
    expect(facts).not.toContain("12.15");
    expect(facts).toContain("5,102");
  });
  it("the figures check fails a draft that prints the unconfirmed 12.15%", () => {
    const checks = runDraftChecks(
      {
        headline: "M&M profit up",
        summary: "s.",
        body: "Standalone profit reportedly rose 12.15% to Rs 5,102 crore.",
        seoTitle: "t",
        seoDescription: "d",
        tags: ["a", "b"],
        claimIdsUsed: ["P1"],
      },
      {
        allowedText: [claimFacts(partial), MM_FILING].join("\n"),
        givenIds: ["P1"],
        copySources: [],
      },
    );
    const figures = checks.find((c) => c.check === "figures")!;
    expect(figures.passed).toBe(false);
    expect(figures.note).toContain("12.15%");
  });
});

describe("BUG-21: company identity", () => {
  it("names the company only as the exact phrase, not a group company", () => {
    expect(
      namesOrganisationExactly("MAHINDRA & MAHINDRA LIMITED Outcome of Board Meeting", MM),
    ).toBe(true);
    expect(namesOrganisationExactly("Mahindra and Mahindra Ltd announced", MM)).toBe(true);
    expect(
      namesOrganisationExactly("MAHINDRA LOGISTICS LIMITED Outcome of Board Meeting", MM),
    ).toBe(false);
    expect(namesOrganisationExactly("Mahindra & Mahindra Financial Services Limited", MM)).toBe(
      false,
    );
    expect(namesOrganisationExactly("Tech Mahindra Limited", "Mahindra")).toBe(false);
  });
  it("the gate does not treat a Mahindra Logistics filing as M&M's own", () => {
    const logistics =
      "MAHINDRA LOGISTICS LIMITED Outcome of Board Meeting [Units stated: (Rs. crores)] Profit after tax 4,587.88 3,000.00";
    const a = gateOne(
      claim({ text: "M&M profit was Rs 4,587.88 crore", figures: ["Rs 4,587.88 crore"] }),
      logistics,
      { publisher: "nseindia.com", url: "https://nsearchives.nseindia.com/x.pdf" },
    );
    expect(a.status).not.toBe("verified");
  });
  it("a Mahindra Holidays page on the group domain is not M&M's official source", () => {
    const page =
      "Mahindra Holidays & Resorts India Ltd. Announces Results for Q2 FY27 (Rs. crores) PAT 4,587.88 3,000.00";
    const a = gateOne(
      claim({ text: "M&M profit was Rs 4,587.88 crore", figures: ["Rs 4,587.88 crore"] }),
      page,
      {
        sourceType: "official_company",
        publisher: "mahindra.com",
        url: "https://www.mahindra.com/news-room/x",
      },
    );
    expect(a.status).not.toBe("verified");
  });
});

describe("BUG-22: boilerplate does not confirm a deal stage", () => {
  it("'signed' on a filing is not an announcement; 'signed a share purchase agreement' is", () => {
    expect(
      stageSupported("announced", "This document is digitally signed by the Company Secretary.")
        .found,
    ).toBe(false);
    expect(
      stageSupported("announced", "The Company has signed a share purchase agreement with X.")
        .found,
    ).toBe(true);
  });
  it("leadership changes are not stage-checked (the stage applies to deals)", () => {
    const a = gateOne(
      claim({
        text: "Shuchi Suri will become Chief Sales & Marketing Officer from April 1, 2027",
        type: "leadership_change",
        figures: ["April 1, 2027"],
        stage: "announced",
      }),
      "MAHINDRA & MAHINDRA LIMITED Ms. Shuchi Suri will transition to the role of Chief Sales & Marketing Officer with effect from 1st April 2027.",
    );
    expect(a.status).toBe("verified");
  });
});

describe("BUG-04: amounts in the claim text are checked even when missing from figures[]", () => {
  it("figuresToCheck adds them, but not period markers like Q2FY27", () => {
    expect(
      figuresToCheck({ text: "Profit rose 12% to Rs 5,000 crore in Q2FY27", figures: ["12%"] }),
    ).toEqual(["12%", "Rs 5,000 crore"]);
  });
});

describe("BUG-23: unsupported sentences are flagged", () => {
  const allowed =
    "Sebi has eased KYC requirements for NRIs, OCIs and foreign nationals, allowing them to complete onboarding digitally while residing overseas, subject to specified conditions.";
  it("flags the live SEBI draft's invented background, keeps the supported sentence", () => {
    const flagged = untraceableSentences(
      "SEBI has reportedly eased KYC requirements for NRIs, OCIs and foreign nationals, according to media reports. " +
        "Traditionally, cross-border and non-resident participants have navigated administrative hurdles when completing their documentation. " +
        "Market participants await formal notifications from the regulatory authority for complete operational guidelines.",
      allowed,
    );
    expect(flagged).toHaveLength(2);
    expect(flagged[0]).toMatch(/^Traditionally/);
  });
});

describe("BUG-24: reporting basis and period", () => {
  it("a standalone claim is not confirmed by a consolidated-only text, and vice versa", () => {
    expect(basisAndPeriod("standalone profit rose", "Consolidated results: profit 100").found).toBe(
      false,
    );
    expect(
      basisAndPeriod("consolidated profit rose", "Statement of consolidated results").found,
    ).toBe(true);
  });
  it("a Q2 FY27 claim is not confirmed by a text for the quarter ended 30 June 2026 only", () => {
    expect(
      basisAndPeriod("Q2 FY27 profit rose", "for the quarter ended 30th June, 2026").found,
    ).toBe(false);
    expect(
      basisAndPeriod("Q2 FY27 profit rose", "for the quarter ended 30th September, 2026").found,
    ).toBe(true);
    expect(basisAndPeriod("Q2 FY27 profit rose", "Results table (Rs. crores)").found).toBe(true); // silent
  });
});

describe("E2E-03 / E2E-04: figure tokens in drafts and articles", () => {
  const figuresCheck = (body: string, allowed = "The company reported results.") =>
    runDraftChecks(
      {
        headline: "h",
        summary: "s.",
        body,
        seoTitle: "t",
        seoDescription: "d",
        tags: ["a", "b"],
        claimIdsUsed: ["K1"],
      },
      { allowedText: allowed, givenIds: ["K1"], copySources: [] },
    ).find((c) => c.check === "figures")!;
  it("digits inside words and names are not figures (5G, Covid-19, Web3, Nifty50, Q3 FY27, E2E, c1)", () => {
    expect(
      figuresCheck(
        "The 5G rollout, Covid-19 relief, Web3 and Nifty50 stocks in Q3 FY27; E2E test c1.",
      ).passed,
    ).toBe(true);
  });
  it("real figures are still checked", () => {
    expect(figuresCheck("Profit rose to ₹999 crore.").passed).toBe(false);
    expect(figuresCheck("Profit rose 12% this quarter.").passed).toBe(false);
  });
  it("notes don't carry trailing punctuation", () => {
    const check = figuresCheck("It takes effect from December 3, 2026, after notice.");
    expect(check.passed).toBe(false);
    expect(check.note).toBe("Not in verified claims or evidence: 3, 2026");
  });
});
