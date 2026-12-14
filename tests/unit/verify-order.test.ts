import { describe, expect, it } from "vitest";
import { prepareStoryVerification } from "@/features/research/pipeline";
import type { CandidateReport, ResearchRun } from "@/features/research/types";
import { beginVerifyPass, checkedAutomatically, verifyOrder } from "@/features/research/verify";
import type { ServerEnv } from "@/lib/env";
import { candidate } from "./fixtures";

const story = (rank: number, headline: string, verifiable = true): CandidateReport =>
  candidate({ id: `c${rank}`, rank, headline, verifiable, status: "not_processed" });

describe("verifyOrder", () => {
  it("gives at most half of the verified places to results stories, best others next", () => {
    const results = Array.from({ length: 10 }, (_, i) =>
      story(i + 1, `Company${i} Q2 results: net profit rises`),
    );
    const others = [
      story(11, "Sebi bars EKI Energy from market"),
      story(12, "Marathon Nextgen to buy 60% stake in Mumbai project"),
      story(13, "IREDA appoints new CMD"),
      story(14, "CCI clears Vodafone stake deal"),
      story(15, "RBI imposes penalty on two banks"),
      story(16, "Unverifiable market move", false),
    ];
    const order = verifyOrder({ candidates: [...others, ...results] }, 12).map((c) => c.rank);
    // Five other checkable stories: results fill the places left, the unverifiable one never does.
    expect(order.slice(0, 12).filter((r) => r <= 10)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(order.slice(0, 12)).toEqual(expect.arrayContaining([11, 12, 13, 14, 15]));
    expect(order.slice(12)).toEqual([8, 9, 10, 16]); // waiting, the unverifiable one last
  });

  it("fills the places with results when there aren't enough other stories", () => {
    const results = Array.from({ length: 8 }, (_, i) =>
      story(i + 1, `Company${i} Q2 profit jumps`),
    );
    const order = verifyOrder({ candidates: [...results, story(9, "Sebi bars X")] }, 6).map(
      (c) => c.rank,
    );
    expect(order.slice(0, 6)).toEqual([1, 2, 3, 9, 4, 5]);
  });
});

describe("verifyOrder by trending", () => {
  const trend = (score: number) => ({ googlePublishers: score, googleTrends: false, score });

  it("checks the most trending verifiable stories first, unmeasured after, rank breaking ties", () => {
    const a = { ...story(1, "Infosys wins deal"), trend: trend(2) };
    const b = { ...story(2, "Sebi bars X"), trend: trend(14) };
    const c = story(3, "RBI cancels licence"); // not measured
    const d = { ...story(4, "Tata Steel appoints CFO"), trend: trend(14) };
    const e = { ...story(5, "Market rally", false), trend: trend(40) };
    const order = verifyOrder({ candidates: [a, b, c, d, e] }, 5).map((s) => s.rank);
    expect(order).toEqual([2, 4, 1, 3, 5]);
  });
});

describe("stories Gemini judged unverifiable", () => {
  it("are never in the verified places, even with places to spare", () => {
    const order = verifyOrder(
      { candidates: [story(1, "Infosys shares jump 4%", false), story(2, "Sebi bars X")] },
      12,
    );
    expect(order.map((c) => c.rank)).toEqual([2, 1]);
    expect(checkedAutomatically(order[1]!)).toBe(false);
  });

  it("are still checked when a regulator's or exchange's own feed published them", () => {
    const own = candidate({ id: "o", rank: 3, verifiable: false, publisher: "RBI" });
    expect(checkedAutomatically(own)).toBe(true);
    expect(checkedAutomatically({ verifiable: undefined, publisher: "Mint" })).toBe(true);
  });

  it("are not queued when a pass starts; the editor is told how to check one", () => {
    const run = {
      candidates: [story(1, "Infosys shares jump 4%", false), story(2, "Sebi bars X")],
      counts: { searchesUsed: 0, aiCallsUsed: 0 },
    } as unknown as ResearchRun;
    beginVerifyPass(run, { NEWS_RESEARCH_MAX_VERIFY: 12 } as ServerEnv);
    const [shares, sebi] = run.candidates;
    expect(sebi!.status).toBe("queued");
    expect(shares!.status).toBe("not_processed");
    expect(shares!.statusReason).toMatch(/Verify this story/);
  });
});

describe("prepareStoryVerification", () => {
  const run = (stage: ResearchRun["stage"]): ResearchRun =>
    ({
      stage,
      error: null,
      finishedAt: "x",
      stageDetail: "",
      currentStep: null,
      draftQueue: [],
      counts: { searchesUsed: 3, aiCallsUsed: 4 } as ResearchRun["counts"],
      candidates: [
        story(20, "Big deal outside the top 12"),
        candidate({ id: "c1", status: "verified" }),
      ],
    }) as unknown as ResearchRun;

  it("queues only the chosen story as its own pass, without extending to others", () => {
    const r = run("completed");
    expect(prepareStoryVerification(r, "c20", "Asha")).toBeNull();
    expect(r).toMatchObject({
      stage: "processing",
      currentStep: "verify",
      finishedAt: null,
      stageDetail: "Verifying one story chosen by Asha",
    });
    expect(r.candidates.map((c) => c.status)).toEqual(["queued", "verified"]);
    expect(r.verifyPass).toMatchObject({ searchesAtStart: 3, aiCallsAtStart: 4, extra: 28 });
  });

  it("refuses verified or unknown stories, and runs that are going or cancelled", () => {
    expect(prepareStoryVerification(run("completed"), "c1", "A")).toMatch(/already verified/);
    expect(prepareStoryVerification(run("completed"), "c99", "A")).toMatch(/not in this run/);
    expect(prepareStoryVerification(run("processing"), "c20", "A")).toMatch(/in progress/);
    expect(prepareStoryVerification(run("cancelled"), "c20", "A")).toMatch(/cancelled/);
  });
});
