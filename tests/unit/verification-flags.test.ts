// Phase C: warnings for editors (old news, headline beyond the source, attribution only, an
// "order" that is only a letter of intent), the order check in the gate, news-agency lineage and
// global official authorities. All decided by application code.
import { describe, expect, it } from "vitest";
import type { EvidenceLink, ExtractedClaim } from "@/features/research/gemini";
import { orderFirmness } from "@/features/research/figures";
import { storyFlags, wireOf } from "@/features/research/flags";
import { knownAuthorityDomain, type DomainCheck } from "@/features/research/official-domains";
import type { ClaimAssessment } from "@/features/research/types";
import { gate, independentPublishers } from "@/features/research/verify";
import { candidate, record } from "./fixtures";

const PASSAGE = "(Rs. crores) Profit after tax 6,539.00 5,445.00 for the quarter ended September";

const assessed = (o: Partial<ClaimAssessment> = {}): ClaimAssessment => ({
  id: "c1-k1",
  claim: "Jio Platforms' Q2 profit was Rs 6,539 crore",
  type: "earnings",
  status: "verified",
  materiality: "high",
  authority: "Jio Platforms",
  figures: ["Rs 6,539 crore"],
  stage: "not_applicable",
  basis: "fact",
  links: [{ evidenceId: "c1-e1", relation: "supports" }],
  evidenceUrls: [],
  explanation: "",
  gaps: "",
  ...o,
});

function story(o: { headline?: string; claims?: ClaimAssessment[]; evidenceDate?: string } = {}) {
  return candidate({
    headline: o.headline ?? "Jio Platforms Q2 profit at Rs 6,539 crore",
    publishedAt: "2026-12-02T10:00:00.000Z",
    claims: o.claims ?? [assessed()],
    evidence: [
      record({
        id: "c1-e1",
        kind: "primary",
        sourceType: "official_filing",
        retrieval: "page",
        publisher: "nseindia.com",
        publishedAt: o.evidenceDate ?? "2026-12-02T08:00:00.000Z",
      }),
    ],
  });
}
const excerpts = new Map([["c1-e1", PASSAGE]]);
const kinds = (c: ReturnType<typeof story>) => storyFlags(c, excerpts).map((f) => f.kind);

describe("story warnings", () => {
  it("raises none for a story its official source fully backs", () => {
    expect(kinds(story())).toEqual([]);
  });

  it("warns when the official source is dated a week or more before the story", () => {
    const flags = storyFlags(story({ evidenceDate: "2026-11-10T00:00:00.000Z" }), excerpts);
    expect(flags.map((f) => f.kind)).toEqual(["old_news"]);
    expect(flags[0]!.note).toContain("22 days before");
    expect(kinds(story({ evidenceDate: "2026-11-28T00:00:00.000Z" }))).toEqual([]);
  });

  it("warns about a headline figure or superlative the official source doesn't have", () => {
    expect(kinds(story({ headline: "Jio Platforms Q2 profit jumps to Rs 7,200 crore" }))).toEqual([
      "headline_figure",
    ]);
    expect(
      kinds(story({ headline: "Jio Platforms posts record Q2 profit of Rs 6,539 crore" })),
    ).toEqual(["headline_superlative"]);
  });

  it("warns when the story rests only on unconfirmed attribution", () => {
    const claims = [assessed({ basis: "attributed", status: "unverified", links: [] })];
    expect(kinds(story({ claims }))).toEqual(["attributed_only"]);
    // One confirmed claim is enough not to warn.
    expect(kinds(story({ claims: [{ ...claims[0]!, status: "verified" }] }))).toEqual([]);
  });

  it("warns when an order is only a letter of intent", () => {
    const claims = [
      assessed({
        status: "partially_verified",
        calculations: {
          evidenceUrl: "u",
          results: [
            { check: "order_type", subject: "order vs letter of intent", passed: false, note: "" },
          ],
        },
      }),
    ];
    expect(kinds(story({ claims }))).toEqual(["order_not_confirmed"]);
  });
});

describe("order vs letter of intent", () => {
  const ORDER = "Larsen & Toubro bags order worth Rs 2,500 crore from NHAI";
  it("is not confirmed by a letter of intent or L1 status alone", () => {
    expect(orderFirmness(ORDER, "We have received a Letter of Intent (LoI) from NHAI").found).toBe(
      false,
    );
    expect(orderFirmness(ORDER, "L&T has emerged as the L1 bidder for the project").found).toBe(
      false,
    );
  });
  it("is confirmed by a letter of award or a purchase order", () => {
    expect(orderFirmness(ORDER, "received a Letter of Award (LoA) from NHAI").found).toBe(true);
    expect(orderFirmness(ORDER, "received a purchase order following the LoI").found).toBe(true);
  });
  it("doesn't apply to claims that aren't about an order", () => {
    expect(orderFirmness("TCS Q2 profit rises 5%", "lowest bidder").found).toBe(true);
  });

  it("keeps the gate from verifying an order the filing calls a letter of intent", () => {
    const cl: ExtractedClaim & { id: string } = {
      id: "c1-k1",
      text: "Larsen & Toubro bagged an order worth Rs 2,500 crore from NHAI",
      type: "corporate_action",
      materiality: "high",
      entities: ["Larsen & Toubro"],
      authority: "Larsen & Toubro",
      authorityKind: "company",
      figures: ["Rs 2,500 crore"],
      authorityWebsite: "larsentoubro.com",
      stage: "not_applicable",
    };
    const c = candidate({
      claims: [assessed({ id: cl.id, claim: cl.text, status: "unverified", links: [] })],
    });
    const text =
      "LARSEN & TOUBRO LIMITED Disclosure under Regulation 30. The company has received a Letter of Intent from NHAI for a project worth Rs 2,500 crore.";
    const evidence = [
      {
        text,
        claimIds: new Set([cl.id]),
        record: record({
          id: "c1-e1",
          kind: "primary",
          sourceType: "official_filing",
          retrieval: "page",
          publisher: "nseindia.com",
        }),
      },
    ];
    const links: EvidenceLink[] = [
      {
        claimId: cl.id,
        evidenceId: "c1-e1",
        relation: "supports",
        explanation: "",
        unconfirmed: "",
      },
    ];
    gate(c, [cl], evidence, links, new Map<string, DomainCheck>());
    const a = c.claims[0]!;
    expect(a.status).toBe("partially_verified");
    expect(a.calculations!.results.find((r) => r.check === "order_type")!.passed).toBe(false);
  });
});

describe("news-agency lineage", () => {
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

  it("reads the agency a report credits", () => {
    expect(wireOf("New Delhi, Dec 2 (PTI) The company said")).toBe("PTI");
    expect(wireOf("animal spirits return to markets")).toBeNull();
  });

  it("counts reports crediting the same agency once, however differently they are written", () => {
    const items = [
      sec("economictimes.indiatimes.com", "Jio Platforms profit rises on tariff hikes (PTI)"),
      sec("business-standard.com", "Mumbai (PTI) Reliance's digital arm reported higher earnings"),
      sec("moneycontrol.com", "Jio Platforms beats estimates, brokerages raise targets"),
    ];
    expect(independentPublishers(items, "Mint", "https://www.livemint.com/x")).toBe(2);
  });

  it("doesn't count the lead story's own agency as independent", () => {
    const items = [sec("economictimes.indiatimes.com", "Jio Platforms profit rises (PTI)")];
    expect(independentPublishers(items, "Mint", "https://www.livemint.com/x", "PTI")).toBe(0);
  });
});

describe("global official authorities", () => {
  it("knows central banks and international bodies", () => {
    expect(knownAuthorityDomain("European Central Bank")).toBe("ecb.europa.eu");
    expect(knownAuthorityDomain("Bank of England")).toBe("bankofengland.co.uk");
    expect(knownAuthorityDomain("People's Bank of China")).toBe("pbc.gov.cn");
    expect(knownAuthorityDomain("IMF")).toBe("imf.org");
  });
});
