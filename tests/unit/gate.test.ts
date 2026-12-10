import { describe, expect, it } from "vitest";
import type { EvidenceLink, ExtractedClaim } from "@/features/research/gemini";
import type { DomainCheck } from "@/features/research/official-domains";
import { gate, independentPublishers, pickForModel } from "@/features/research/verify";
import { candidate, record } from "./fixtures";

const FILING =
  "TVS MOTOR COMPANY LIMITED Outcome of Board Meeting. Profit After Tax grew by 52% at Rs. 1,377 Crores in Q2 FY27.";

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

function run(
  claims: Claim[],
  items: { text: string; overrides?: Parameters<typeof record>[0] }[],
  links: Partial<EvidenceLink>[],
) {
  const c = candidate({
    claims: claims.map((cl) => ({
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
    })),
  });
  const evidence = items.map((it, i) => ({
    text: it.text,
    claimIds: new Set(claims.map((cl) => cl.id)),
    record: record({ id: `c1-e${i + 1}`, ...it.overrides }),
  }));
  const full: EvidenceLink[] = links.map((l) => ({
    claimId: "c1-k1",
    evidenceId: "c1-e1",
    relation: "supports",
    explanation: "model explanation",
    unconfirmed: "",
    ...l,
  }));
  gate(c, claims, evidence, full, domains);
  return c;
}

describe("gate (claim statuses decided by code)", () => {
  it("drops a link to an id the matcher wasn't given instead of failing the story", () => {
    const c = run([claim()], [{ text: FILING }], [{}, { evidenceId: "c1-e9" }]);
    expect(c.claims[0]!.status).toBe("verified");
    expect(c.status).toBe("verified");
    // Only an answer with no usable link at all fails the story.
    const bad = run([claim()], [{ text: FILING }], [{ evidenceId: "c1-e9" }]);
    expect(bad.status).toBe("verification_failed");
  });

  it("verifies when an authoritative filing supports it and contains every figure", () => {
    const c = run([claim()], [{ text: FILING }], [{}]);
    expect(c.claims[0]!.status).toBe("verified");
    expect(c.status).toBe("verified");
  });

  it("ignores a contradiction from a stale document (e.g. last year's results)", () => {
    const c = run(
      [claim()],
      [{ text: FILING, overrides: { stale: true } }],
      [{ relation: "contradicts" }],
    );
    expect(c.claims[0]!.status).toBe("unverified");
    expect(c.status).not.toBe("conflicting_evidence");
  });

  it("does not treat another company's filing that merely mentions the company as official", () => {
    // A supplier's filing: its own letterhead first, the customer named only deep in the text.
    const supplier =
      "RAUNAQ INTERNATIONAL LIMITED Website: www.raunaqinternational.com Outcome of Board Meeting. " +
      "x ".repeat(2000) +
      "Key customer TVS Motor Company reported Profit After Tax grew by 52% at Rs. 1,377 Crores in Q2 FY27.";
    const c = run([claim()], [{ text: supplier }], [{}]);
    expect(c.claims[0]!.status).toBe("partially_verified");
    expect(c.claims[0]!.explanation).toContain("not TVS Motor Company's own");
  });

  it("does not verify a page that only mentions the entity (model: does_not_establish)", () => {
    const c = run(
      [claim()],
      [{ text: "TVS MOTOR COMPANY LIMITED corporate governance report." }],
      [{ relation: "does_not_establish" }],
    );
    expect(c.claims[0]!.status).toBe("unverified");
    expect(c.claims[0]!.explanation).toContain("does not mean");
  });

  it("never trusts the model when a figure is missing from the official text", () => {
    const c = run([claim({ figures: ["52%", "₹1,219 crore"] })], [{ text: FILING }], [{}]);
    expect(c.claims[0]!.status).toBe("partially_verified");
    expect(c.claims[0]!.explanation).toContain("1,219");
  });

  it("marks conflicting evidence when an official source contradicts", () => {
    const c = run(
      [claim()],
      [{ text: FILING }],
      [{ relation: "contradicts", explanation: "filing says 46%" }],
    );
    expect(c.claims[0]!.status).toBe("conflicting_evidence");
    expect(c.status).toBe("conflicting_evidence");
  });

  it("only partially verifies with secondary news support (missing primary evidence)", () => {
    const c = run(
      [claim()],
      [
        {
          text: FILING,
          overrides: {
            kind: "secondary",
            sourceType: "independent_news",
            retrieval: "snippet",
            publisher: "moneycontrol.com",
          },
        },
      ],
      [{}],
    );
    expect(c.claims[0]!.status).toBe("partially_verified");
    expect(c.claims[0]!.explanation).toContain("independent news");
  });

  it("does not accept a search snippet of an official page as proof", () => {
    const c = run([claim()], [{ text: FILING, overrides: { retrieval: "snippet" } }], [{}]);
    expect(c.claims[0]!.status).toBe("partially_verified");
  });

  it("does not accept a stale official document for a new event", () => {
    const c = run([claim()], [{ text: FILING, overrides: { stale: true } }], [{}]);
    expect(c.claims[0]!.status).toBe("partially_verified");
    expect(c.claims[0]!.explanation).toContain("older");
  });

  it("rejects another company's filing as evidence (TVS filing for a Meesho claim)", () => {
    const meesho = claim({
      authority: "Meesho",
      entities: ["Meesho"],
      text: "Meesho Q2 revenue rose 52% to ₹1,377 crore",
    });
    const c = run([meesho], [{ text: FILING }], [{}]);
    expect(c.claims[0]!.status).not.toBe("verified");
  });

  it("checks the deal stage: 'completed' is not confirmed by an 'approved' filing", () => {
    const deal = claim({ type: "acquisition", stage: "completed", figures: [] });
    const c = run([deal], [{ text: `${FILING} The Board approved the acquisition.` }], [{}]);
    expect(c.claims[0]!.status).toBe("partially_verified");
    expect(c.claims[0]!.explanation).toContain("completed");
  });

  it("fails verification when the AI references unknown ids", () => {
    const c = run([claim()], [{ text: FILING }], [{ evidenceId: "c1-e99" }]);
    expect(c.status).toBe("verification_failed");
    expect(c.statusReason).toContain("does not mean the story is false");
  });
});

describe("story roll-up", () => {
  it("is partially_verified when only some material claims are verified; low claims don't count", () => {
    const k2 = claim({
      id: "c1-k2",
      text: "Revenue rose to ₹9,999 crore",
      figures: ["₹9,999 crore"],
    });
    const low = claim({
      id: "c1-k3",
      materiality: "low",
      text: "TVS is based in Chennai",
      figures: [],
    });
    const c = run([claim(), k2, low], [{ text: FILING }], [{}, { claimId: "c1-k2" }]);
    expect(c.claims.map((a) => a.status)).toEqual(["verified", "partially_verified", "unverified"]);
    expect(c.status).toBe("partially_verified");
    expect(c.statusReason).toContain("1 of 2");
  });

  it("is unverified when nothing establishes any material claim", () => {
    const c = run([claim()], [{ text: FILING }], []);
    expect(c.status).toBe("unverified");
  });
});

describe("independent corroboration", () => {
  const sec = (publisher: string, text: string) => ({
    text,
    claimIds: new Set<string>(),
    record: record({
      kind: "secondary",
      sourceType: "independent_news",
      retrieval: "snippet",
      publisher,
      url: `https://${publisher}/x`,
    }),
  });
  it("counts syndicated copies of the same report once", () => {
    const wire =
      "TVS Motor Q2 profit jumps 52 percent to Rs 1377 crore on strong two wheeler sales PTI";
    const items = [
      sec("economictimes.indiatimes.com", wire),
      sec("business-standard.com", wire),
      sec(
        "moneycontrol.com",
        "TVS Motor net profit rises sharply as EV volumes climb, brokerages raise targets",
      ),
    ];
    expect(independentPublishers(items, "Mint Markets", "https://www.livemint.com/x")).toBe(2);
  });
  it("excludes the story's own publisher", () => {
    expect(
      independentPublishers(
        [sec("livemint.com", "a b c d")],
        "Mint Markets",
        "https://www.livemint.com/x",
      ),
    ).toBe(0);
  });
});

describe("pickForModel: the evidence the matcher sees", () => {
  const ev = (id: string, claimIds: string[], kind: "primary" | "secondary" = "primary") => ({
    text: "",
    claimIds: new Set(claimIds),
    record: record({ id, kind, retrieval: "page", stale: false }),
  });

  it("gives every claim its own best evidence before a second item for any claim", () => {
    // 12 official pages for claim 1, one for claim 2, one news report for claim 3.
    const items = [
      ...Array.from({ length: 12 }, (_, i) => ev(`k1-${i}`, ["k1"])),
      ev("k2-0", ["k2"]),
      ev("k3-0", ["k3"], "secondary"),
    ];
    const picked = pickForModel(items, [{ id: "k1" }, { id: "k2" }, { id: "k3" }]).map(
      (e) => e.record.id,
    );
    expect(picked).toHaveLength(12);
    expect(picked).toContain("k2-0");
    expect(picked).toContain("k3-0");
    // Official pages still come before the news report.
    expect(picked.indexOf("k3-0")).toBe(picked.length - 1);
  });
});
