// QA Phase 2 · Step 4: financial verification regression tests (deterministic, no I/O).
//
// Convention: each `it("FIXED Rxx …")` asserts the CORRECT behaviour. It is reported as
// an expected failure today; when the defect is fixed it starts passing and Vitest flags it, so
// remove `.fails` then. Plain `it(...)` are positive controls that must keep passing.
import { describe, expect, it } from "vitest";
import { runDraftChecks } from "@/features/research/draft-checks";
import { checkFigure, stageSupported, unitOf } from "@/features/research/figures";
import type { EvidenceLink, ExtractedClaim } from "@/features/research/gemini";
import type { DomainCheck } from "@/features/research/official-domains";
import { gate } from "@/features/research/verify";
import { candidate, record } from "./fixtures";

type Claim = ExtractedClaim & { id: string };

const claim = (overrides: Partial<Claim> = {}): Claim => ({
  id: "c1-k1",
  text: "TVS Motor's Q2 profit jumped 52% to ₹1,377 crore",
  type: "earnings",
  materiality: "high",
  entities: ["TVS Motor Company"],
  authority: "TVS Motor Company",
  authorityKind: "company",
  figures: ["52%", "₹1,377 crore"],
  authorityWebsite: "tvsmotor.com",
  stage: "not_applicable",
  ...overrides,
});

const domains = new Map<string, DomainCheck>([
  [
    "TVS Motor Company",
    { entity: "TVS Motor Company", domain: "tvsmotor.com", status: "validated", reason: "" },
  ],
]);

/** Runs the real gate with the model saying "supports" for every claim on one official filing. */
function gateWith(
  claims: Claim[],
  filingText: string,
  relation: EvidenceLink["relation"] = "supports",
) {
  const c = candidate({
    claims: claims.map((cl) => ({
      id: cl.id,
      claim: cl.text,
      type: cl.type,
      status: "unverified" as const,
      materiality: cl.materiality,
      authority: cl.authority,
      figures: cl.figures,
      stage: cl.stage,
      links: [],
      evidenceUrls: [],
      explanation: "",
      gaps: "",
    })),
  });
  const material = claims.filter((cl) => cl.materiality !== "low");
  const evidence = [
    {
      text: filingText,
      claimIds: new Set(claims.map((cl) => cl.id)),
      record: record({ id: "c1-e1" }),
    },
  ];
  const links: EvidenceLink[] = material.map((cl) => ({
    claimId: cl.id,
    evidenceId: "c1-e1",
    relation,
    explanation: "model explanation",
    unconfirmed: "",
  }));
  gate(c, material, evidence, links, domains);
  return c;
}

const filing = (body: string) => `TVS MOTOR COMPANY LIMITED Outcome of Board Meeting. ${body}`;

describe("positive controls (must keep passing)", () => {
  it("verifies the correct figure in the same unit", () => {
    const c = gateWith(
      [claim()],
      filing("Profit After Tax grew by 52% at Rs. 1,377 Crores in Q2 FY27."),
    );
    expect(c.claims[0]!.status).toBe("verified");
  });
  it("rejects a different amount in the same unit", () => {
    const c = gateWith(
      [claim()],
      filing("Profit After Tax grew by 52% at Rs. 1,277 Crores in Q2 FY27."),
    );
    expect(c.claims[0]!.status).toBe("partially_verified");
  });
  it("accepts an exact cross-unit conversion (₹63.33 crore = 633.27 million, rounded)", () => {
    expect(checkFigure("₹63.33 crore", "Net profit (Amt in Rs. millions) 633.27").found).toBe(true);
  });
  it("distinguishes percent from basis points", () => {
    expect(checkFigure("50 bps", "Rate cut of 50%").found).toBe(false);
  });
  it("matches dates across formats", () => {
    expect(checkFigure("December 2, 2026", "Board meeting held on 02.12.2026").found).toBe(true);
  });
});

describe("R01 compound unit 'lakh crore'", () => {
  it("FIXED R01: unitOf reads 'lakh crore' as its own unit (1 lakh crore = 1,00,000 crore)", () => {
    expect(unitOf("₹1.2 lakh crore")).toBe("lakh crore");
  });
  it("control: ₹1.2 lakh crore matches ₹1,20,000 crore and ₹1.2 trillion", () => {
    expect(checkFigure("₹1.2 lakh crore", "Revenue of Rs 1,20,000 crore").found).toBe(true);
    expect(checkFigure("₹1.2 lakh crore", "revenue of ₹1.2 trillion").found).toBe(true);
    expect(checkFigure("₹1.2 lakh", "Rs 1.2 lakh crore").found).toBe(false);
  });
  it("FIXED R01: ₹1.2 lakh crore must not match ₹1.2 crore (100,000× off)", () => {
    expect(checkFigure("₹1.2 lakh crore", "Revenue for the quarter was Rs 1.2 crore.").found).toBe(
      false,
    );
  });
  it("FIXED R01 (gate): a lakh-crore claim is VERIFIED against a filing that says crore", () => {
    const c = gateWith(
      [
        claim({
          text: "TVS Motor's revenue rose to ₹1.2 lakh crore",
          figures: ["₹1.2 lakh crore"],
        }),
      ],
      filing("Revenue from operations was Rs. 1.2 crore for the quarter."),
    );
    expect(c.claims[0]!.status).not.toBe("verified");
  });
  // Phase 1 hypothesis corrected: the draft check's NUMBER pattern captures "1.2 lakh" (unit lakh),
  // so a lakh-crore draft figure does NOT pass against crore evidence. R01 affects the gate only.
  it("control: draft check catches ₹1.2 lakh crore against evidence of ₹1.2 crore", () => {
    const checks = runDraftChecks(
      {
        headline: "Revenue at ₹1.2 lakh crore",
        summary: "s.",
        body: "Revenue was ₹1.2 lakh crore.",
        seoTitle: "t",
        seoDescription: "d",
        tags: ["a", "b"],
        claimIdsUsed: ["K1"],
      },
      {
        allowedText: "Revenue from operations was Rs. 1.2 crore.",
        givenIds: ["K1"],
        copySources: [],
      },
    );
    expect(checks.find((c) => c.check === "figures")!.passed).toBe(false);
  });
});

describe("R02 currency ignored", () => {
  it("FIXED R02: $100 million must not match Rs 100 million", () => {
    expect(checkFigure("$100 million", "Order worth Rs 100 million received.").found).toBe(false);
  });
  it("FIXED R02 (gate): a USD order claim is VERIFIED against an INR filing", () => {
    const c = gateWith(
      [
        claim({
          text: "TVS Motor won a $100 million export order",
          type: "corporate_action",
          figures: ["$100 million"],
        }),
      ],
      filing("The Company has received an order worth Rs 100 million."),
    );
    expect(c.claims[0]!.status).not.toBe("verified");
  });
});

describe("R03 bare number anywhere + unit declared anywhere", () => {
  it("FIXED R03: ₹1,377 crore must not match an employee count in a crore-denominated filing", () => {
    expect(
      checkFigure("₹1,377 crore", "(Rs. in crore) Employees: 1,377 persons. Net profit 912.").found,
    ).toBe(false);
  });
  it("FIXED R03 (gate): profit claim VERIFIED when 1,377 is a headcount and profit is 912", () => {
    const c = gateWith(
      [claim({ text: "TVS Motor's Q2 profit was ₹1,377 crore", figures: ["₹1,377 crore"] })],
      filing("(Rs. in crore) Net profit for Q2 FY27: 912. Number of employees: 1,377."),
    );
    expect(c.claims[0]!.status).not.toBe("verified");
  });
});

describe("R04 numbers missing from the AI's figures[] are never checked", () => {
  it("FIXED R04 (gate): claim text says ₹5,000 crore, figures[] is empty, filing never says 5,000 → VERIFIED", () => {
    const c = gateWith(
      [claim({ text: "TVS Motor's Q2 profit was ₹5,000 crore", figures: [] })],
      filing("Profit After Tax for Q2 FY27 was Rs. 1,377 Crores."),
    );
    expect(c.claims[0]!.status).not.toBe("verified");
  });
});

describe("R02/R03 controls after the fix", () => {
  it("a currency written next to the matching number must be the claim's; an unstated one is accepted", () => {
    expect(checkFigure("$100 million", "an order of US$ 100 million").found).toBe(true);
    expect(checkFigure("$100 million", "Order value: 100 million").found).toBe(true);
    expect(checkFigure("₹500", "$500 bonus").found).toBe(false);
  });
  it("a bare number counts in a table row of a filing stated in that unit", () => {
    const table = "(Rs. in crore) Profit after tax 1,377.20 1,102.10 912.00";
    expect(checkFigure("₹1,377.2 crore", table).found).toBe(true);
    expect(checkFigure("$1,377.2 million", "(Rs. in million) Profit 1,377.20 1,102.10").found).toBe(
      false,
    );
  });
});

describe("R05 AI-assigned materiality (documents the risk; design decision, not asserted as a bug)", () => {
  it("RISK R05: a false core claim labelled 'low' is ignored and the story is VERIFIED on a minor true claim", () => {
    const c = gateWith(
      [
        claim({
          id: "c1-k1",
          text: "TVS Motor's Q2 profit tripled to ₹9,999 crore",
          figures: ["₹9,999 crore"],
          materiality: "low",
        }),
        claim({
          id: "c1-k2",
          text: "TVS Motor's board met on October 28, 2026",
          figures: ["October 28, 2026"],
          materiality: "medium",
          type: "corporate_action",
        }),
      ],
      filing("The Board met on 28th October, 2026. Profit After Tax was Rs. 1,377 Crores."),
    );
    expect(c.status).toBe("verified"); // current behaviour: the unchecked false headline claim does not count
  });
});

describe("R14 deal stage is a keyword test", () => {
  it("FIXED R14: 'has not yet approved' must not confirm stage 'approved'", () => {
    expect(stageSupported("approved", "The board has not yet approved the merger.").found).toBe(
      false,
    );
  });
  it("FIXED R14: 'expected to be completed' must not confirm stage 'completed'", () => {
    expect(
      stageSupported("completed", "The acquisition is expected to be completed by March 2027.")
        .found,
    ).toBe(false);
  });
  it("FIXED R14 (gate): 'approved' merger VERIFIED by a filing saying approval is pending", () => {
    const c = gateWith(
      [
        claim({
          text: "TVS Motor's board approved the merger",
          type: "acquisition",
          figures: [],
          stage: "approved",
        }),
      ],
      filing(
        "The board has not yet approved the proposed merger; the proposal is under evaluation.",
      ),
    );
    expect(c.claims[0]!.status).not.toBe("verified");
  });
});

describe("R15 other normalisation gaps", () => {
  it("FIXED R15: $1.5 trillion must not match 1.5 billion", () => {
    expect(checkFigure("$1.5 trillion", "Market value of 1.5 billion dollars").found).toBe(false);
  });
  it("RISK R15: a date without a year matches any year (documents current behaviour)", () => {
    expect(checkFigure("October 28", "Board meeting held on October 28, 2019.").found).toBe(true);
  });
  // checkFigure stays sign-blind by design; since Phase 1 Step 3 the gate's movementCheck marks a
  // loss claimed as a profit (or the reverse) as conflicting (financial-checks.test.ts).
  it("R15: checkFigure alone does not read the sign — 'loss of ₹50 crore' matches 'profit of Rs 50 crore'", () => {
    expect(checkFigure("₹50 crore", "Net profit of Rs 50 crore.").found).toBe(true);
  });
});

describe("R24 advice check false positives (block 'ready')", () => {
  const draft = (body: string) =>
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
      { allowedText: "", givenIds: ["K1"], copySources: [] },
    ).find((c) => c.check === "no_advice")!;
  it("FIXED R24: news usage 'sell-off' must not count as advice", () => {
    expect(draft("Markets saw a sharp sell-off on Monday.").passed).toBe(true);
  });
  it("FIXED R24: 'buy-back' must not count as advice", () => {
    expect(draft("The board approved a buy-back of shares.").passed).toBe(true);
  });
  it("control: a real recommendation is flagged", () => {
    expect(draft("Investors should buy the stock now.").passed).toBe(false);
  });
});
