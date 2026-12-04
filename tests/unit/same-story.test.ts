import { describe, expect, it } from "vitest";
import { buildDraftQueue } from "@/features/research/draft-score";
import { figureKeys, organisationKeys, sameStory } from "@/features/research/same-story";
import type { ClaimAssessment } from "@/features/research/types";
import { candidate } from "./fixtures";

const claim = (authority: string, figures: string[]): ClaimAssessment => ({
  id: `k-${authority}-${figures.join()}`,
  claim: "x",
  type: "other",
  status: "partially_verified",
  materiality: "high",
  authority,
  figures,
  stage: "not_applicable",
  links: [],
  evidenceUrls: [],
  explanation: "",
  gaps: "",
});

const story = (
  id: string,
  rank: number,
  headline: string,
  publisher: string,
  entities: string[],
  claims: ClaimAssessment[],
  score = 5,
) =>
  candidate({
    id,
    rank,
    headline,
    publisher,
    entities,
    claims,
    status: "partially_verified",
    verificationScore: score,
  });

// The run of 4 Dec 2026 drafted these pairs twice.
const rbiET = story(
  "rbi-et",
  3,
  "RBI raises repo rate to 6%: Farms, factories and a world full of risks",
  "Economic Times Markets",
  ["Reserve Bank of India"],
  [claim("Reserve Bank of India", ["6%"])],
  4,
);
const rbiMC = story(
  "rbi-mc",
  5,
  "RBI raises repo rate by 50 bps to 6%, maintains policy stance at 'calibrated tightening'",
  "Moneycontrol",
  ["RBI"],
  [claim("RBI", ["50 bps", "6%"])],
  5,
);
const iredaFE = story(
  "ireda-fe",
  7,
  "IREDA board approves Rs 2,994 cr QIP, caps promoter dilution at 3.76%",
  "Financial Express Markets",
  ["IREDA"],
  [claim("IREDA", ["Rs 2,994 cr", "3.76%"])],
  7,
);
const iredaCNBC = story(
  "ireda-cnbc",
  11,
  "IREDA QIP: Board approves proposal to raise funds up to ₹2,994 crore",
  "CNBC TV18",
  ["Indian Renewable Energy Development Agency Ltd"],
  [claim("Indian Renewable Energy Development Agency Limited", ["₹2,994 crore"])],
  3,
);
const indigo = story(
  "indigo",
  4,
  "Share Buyback: Indigo Paints approves ₹200 crore plan at a 42% premium; Stock jumps 7%",
  "CNBC TV18",
  ["Indigo Paints Ltd"],
  [claim("Indigo Paints", ["₹200 crore", "₹1,400"])],
  30,
);

describe("sameStory", () => {
  it("matches reports of one event worded differently", () => {
    expect(sameStory(rbiET, rbiMC)).toBe(true);
    expect(sameStory(iredaFE, iredaCNBC)).toBe(true); // "IREDA" = initials of the full name
  });

  it("keeps different events apart", () => {
    expect(sameStory(indigo, iredaFE)).toBe(false);
    expect(sameStory(indigo, rbiMC)).toBe(false);
    // Same company, different figures: two events.
    const iredaResults = story(
      "r",
      9,
      "IREDA Q2 profit up 30% to ₹550 crore",
      "Mint",
      ["IREDA"],
      [claim("IREDA", ["30%", "₹550 crore"])],
    );
    expect(sameStory(iredaFE, iredaResults)).toBe(false);
  });

  it("writes figures one way and ignores bare numbers", () => {
    expect([...figureKeys(iredaFE)]).toContain("2994crore");
    expect([...figureKeys(iredaCNBC)]).toContain("2994crore");
    const pp = story("pp", 1, "RBI hikes repo by 0.50 percentage points to 6.0%", "X", [], []);
    expect([...figureKeys(pp)].sort()).toEqual(["50bps", "6%"]);
    const year = story("y", 1, "Sensex at 2026 high in 2026", "X", [], []);
    expect(figureKeys(year).size).toBe(0);
    expect(organisationKeys(iredaCNBC).has("ireda")).toBe(true);
  });
});

describe("buildDraftQueue: one story per event", () => {
  it("queues the best-evidenced report once and lists the others under it", () => {
    const q = buildDraftQueue([rbiET, rbiMC, iredaFE, iredaCNBC, indigo], 10);
    expect(q.map((x) => x.candidateId)).toEqual(["indigo", "ireda-fe", "rbi-mc"]);
    expect(q[1]!.sameStory).toEqual([
      { candidateId: "ireda-cnbc", headline: iredaCNBC.headline, publisher: "CNBC TV18" },
    ]);
    expect(q[2]!.sameStory?.map((o) => o.candidateId)).toEqual(["rbi-et"]);
    expect(q[0]!.sameStory).toBeUndefined();
  });

  it("fills the target with distinct events", () => {
    const q = buildDraftQueue([rbiET, rbiMC, iredaFE, iredaCNBC, indigo], 2);
    expect(q.map((x) => x.candidateId)).toEqual(["indigo", "ireda-fe"]);
  });
});
