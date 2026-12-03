import { describe, expect, it } from "vitest";
import {
  cancelRun,
  ownerBlock,
  prepareDraftRetry,
  prepareResume,
  prepareVerificationRetry,
} from "@/features/research/pipeline";
import type { SessionUser } from "@/lib/roles";
import type { ResearchRun } from "@/features/research/types";
import type { ServerEnv } from "@/lib/env";
import { candidate } from "./fixtures";

const env = { NEWS_RESEARCH_MAX_VERIFY: 12 } as ServerEnv;

function makeRun(stage: ResearchRun["stage"]): ResearchRun {
  return {
    runId: "11111111-2222-3333-4444-555555555555",
    sourceIds: [],
    window: { start: "", end: "" },
    stage,
    currentStep: "verify",
    stageDetail: "Verifying",
    startedAt: "",
    finishedAt: null,
    draftTarget: 10,
    coverage: [],
    items: [],
    excluded: [],
    topicCounts: {},
    draftQueue: [
      {
        candidateId: "c3",
        rank: 3,
        headline: "h",
        verificationScore: 1,
        readiness: "needs_recheck",
        reason: "",
      },
    ],
    counts: { notProcessed: 0 } as ResearchRun["counts"],
    candidates: [
      candidate({ id: "c1", status: "verified" }),
      candidate({ id: "c2", status: "verifying" }),
      candidate({ id: "c3", status: "queued" }),
    ],
    drafts: [],
    warnings: [],
    errorCounts: {},
    timings: [],
    shortfallReasons: [],
    error: null,
    verifyPass: {
      startedAt: "",
      searchesAtStart: 0,
      aiCallsAtStart: 0,
      extra: 0,
      stopReason: null,
    },
  };
}

describe("cancelRun", () => {
  it("stops an unfinished run, keeps finished work and marks waiting stories not verified", () => {
    const run = makeRun("processing");
    expect(cancelRun(run)).toBeNull();
    expect(run).toMatchObject({ stage: "cancelled", currentStep: null, error: null });
    expect(run.finishedAt).toBeTruthy();
    expect(run.candidates.map((c) => c.status)).toEqual([
      "verified",
      "not_processed",
      "not_processed",
    ]);
    expect(run.candidates[1]!.statusReason).toContain("stopped");
    expect(run.counts.notProcessed).toBe(2);
    expect(run.verifyPass).toBeUndefined();
  });

  it("refuses finished runs, and a cancelled run can't be retried back to life", () => {
    for (const stage of ["completed", "failed", "cancelled"] as const)
      expect(cancelRun(makeRun(stage))).toMatch(/already finished/);
    const cancelled = makeRun("processing");
    cancelRun(cancelled);
    expect(prepareVerificationRetry(cancelled, env)).toMatch(/cancelled/);
    expect(prepareDraftRetry(cancelled)).toMatch(/cancelled/);
    expect(cancelled.stage).toBe("cancelled");
  });
});

describe("ownerBlock", () => {
  const user = (id: string, role: SessionUser["role"]): SessionUser => ({
    id,
    email: "",
    name: id,
    role,
  });
  const owned = { ...makeRun("processing"), startedById: "owner", startedBy: "Asha" };

  it("lets only the owner or an admin continue, retry, resume or cancel", () => {
    for (const action of ["continue", "retry", "resume", "cancel", "delete"] as const) {
      expect(ownerBlock(owned, user("owner", "team"), action)).toBeNull();
      expect(ownerBlock(owned, user("boss", "admin"), action)).toBeNull();
      expect(ownerBlock(owned, user("other", "team"), action)).toBe(
        `Only Asha can ${action} this research run.`,
      );
    }
  });

  it("leaves runs from before accounts (no owner) open to any team member, but only admins delete them", () => {
    expect(ownerBlock(makeRun("processing"), user("anyone", "team"), "continue")).toBeNull();
    expect(ownerBlock(makeRun("completed"), user("anyone", "team"), "delete")).toMatch(
      /Only an admin/,
    );
    expect(ownerBlock(makeRun("completed"), user("boss", "admin"), "delete")).toBeNull();
  });
});

describe("prepareResume", () => {
  it("resumes a stopped run where it stopped: verification of what wasn't verified, then drafts", () => {
    const run = makeRun("processing");
    cancelRun(run, "Asha");
    run.draftQueue[0]!.draftError = "old";
    expect(prepareResume(run, env, "Boss")).toBeNull();
    expect(run).toMatchObject({
      stage: "processing",
      currentStep: "verify",
      finishedAt: null,
      stageDetail: "Resumed by Boss",
    });
    expect(run.candidates.map((c) => c.status)).toEqual(["verified", "queued", "queued"]);
    expect(run.verifyPass).toBeDefined();
    expect(run.draftQueue[0]!.draftError).toBeUndefined();
  });

  it("goes back to discovery or ranking when the run stopped before them, and only resumes stopped runs", () => {
    const early = {
      ...makeRun("cancelled"),
      candidates: [],
      coverage: [{ sourceId: "x" }] as ResearchRun["coverage"],
    };
    expect(prepareResume(early, env, "Boss")).toBeNull();
    expect(early).toMatchObject({ stage: "discovering", coverage: [] });
    const ranked = { ...makeRun("failed"), candidates: [], items: [{}] as ResearchRun["items"] };
    expect(prepareResume(ranked, env, "Boss")).toBeNull();
    expect(ranked.stage).toBe("ranking");
    expect(prepareResume(makeRun("processing"), env, "Boss")).toMatch(/in progress/);
    expect(prepareResume(makeRun("completed"), env, "Boss")).toMatch(/complete/);
  });
});
