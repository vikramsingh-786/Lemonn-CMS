import { describe, expect, it } from "vitest";
import { buildDraftQueue, verificationScore } from "@/features/research/draft-score";
import type { ClaimAssessment } from "@/features/research/types";
import { candidate, record } from "./fixtures";

const claim = (
  status: ClaimAssessment["status"],
  materiality: ClaimAssessment["materiality"],
  evidenceId = "c1-e1",
): ClaimAssessment => ({
  id: `k-${Math.random()}`,
  claim: "x",
  type: "earnings",
  status,
  materiality,
  authority: "A",
  figures: [],
  stage: "not_applicable",
  links: [{ evidenceId, relation: "supports" }],
  evidenceUrls: [],
  explanation: "",
  gaps: "",
});

describe("verificationScore", () => {
  it("rewards verified claims, official pages and independent publishers", () => {
    const c = candidate({
      claims: [claim("verified", "high"), claim("verified", "medium")],
      evidence: [record()],
      independentSources: 2,
    });
    const { score, reasons } = verificationScore(c);
    expect(score).toBe(10 + 6 + 2 + 2);
    expect(reasons.join(" ")).toContain("high claim verified +10");
  });
  it("penalises stale evidence and ignores snippets", () => {
    const c = candidate({
      claims: [claim("partially_verified", "high")],
      evidence: [record({ retrieval: "snippet", stale: true })],
    });
    expect(verificationScore(c).score).toBe(3 - 2);
  });
});

describe("buildDraftQueue", () => {
  const mk = (
    id: string,
    rank: number,
    status: ReturnType<typeof candidate>["status"],
    score: number,
    claims: ClaimAssessment[],
  ) => candidate({ id, rank, status, verificationScore: score, claims, headline: `Story ${id}` });
  it("orders by evidence score, keeps eligible stories only, caps at the target", () => {
    const queue = buildDraftQueue(
      [
        mk("a", 1, "verified", 12, [claim("verified", "high")]),
        mk("b", 2, "verified", 20, [claim("verified", "high")]),
        mk("c", 3, "partially_verified", 15, [
          claim("verified", "high"),
          claim("unverified", "medium"),
        ]),
        mk("d", 4, "partially_verified", 30, [claim("partially_verified", "high")]), // high not verified
        mk("e", 5, "conflicting_evidence", 40, [claim("conflicting_evidence", "high")]),
        mk("f", 6, "verified", 12, [claim("verified", "high")]),
      ],
      3,
    );
    expect(queue.map((q) => q.candidateId)).toEqual(["b", "c", "a"]);
    expect(queue.find((q) => q.candidateId === "c")!.readiness).toBe("needs_recheck");
    expect(queue.find((q) => q.candidateId === "b")!.readiness).toBe("ready_for_review");
  });
  it("breaks score ties by rank", () => {
    const queue = buildDraftQueue(
      [
        mk("late", 5, "verified", 10, [claim("verified", "high")]),
        mk("early", 2, "verified", 10, [claim("verified", "high")]),
      ],
      10,
    );
    expect(queue.map((q) => q.candidateId)).toEqual(["early", "late"]);
  });
});

describe("buildDraftQueue: partially verified stories", () => {
  const mk = (
    id: string,
    rank: number,
    status: ReturnType<typeof candidate>["status"],
    score: number,
    claims: ClaimAssessment[],
  ) => candidate({ id, rank, status, verificationScore: score, claims, headline: `Story ${id}` });
  const passing = mk("p1", 1, "verified", 30, [claim("verified", "high")]);
  const someVerified = mk("s1", 2, "partially_verified", 12, [
    claim("unverified", "high"),
    claim("verified", "medium"),
  ]);
  const newsOnly = mk("n1", 3, "partially_verified", 3, [claim("partially_verified", "high")]);
  const conflicting = mk("x1", 4, "conflicting_evidence", 20, [claim("verified", "high")]);
  const unverified = mk("u1", 5, "unverified", 0, [claim("unverified", "high")]);

  it("queues them after the evidence-bar stories, best evidence first, for author review", () => {
    const q = buildDraftQueue([newsOnly, passing, someVerified, conflicting, unverified], 10);
    expect(q.map((x) => x.candidateId)).toEqual(["p1", "s1", "n1"]);
    expect(
      q
        .slice(1)
        .every((x) => x.readiness === "needs_recheck" && x.reason.includes("author must review")),
    ).toBe(true);
  });

  it("still caps the queue at the target", () => {
    expect(buildDraftQueue([passing, someVerified, newsOnly], 2).map((x) => x.candidateId)).toEqual(
      ["p1", "s1"],
    );
  });
});
