// A test run: sample drafts that pass every check (so the autopilot calls no AI on them).
import { describe, expect, it, vi } from "vitest";
import { bodyFormatProblems } from "@/features/research/body-format";
import { runDraftChecks } from "@/features/research/draft-checks";

vi.mock("@/features/research/run-store", () => ({ createRun: vi.fn() }));
const { buildTestRun } = await import("@/features/research/test-run");

describe("test run", () => {
  const run = buildTestRun("Vikram (test run)", "u1", new Date("2026-12-21T10:00:00Z"));

  it("is a finished run of three [TEST] drafts, marked as a test", () => {
    expect(run).toMatchObject({ stage: "completed", test: true, startedBy: "Vikram (test run)" });
    expect(run.drafts).toHaveLength(3);
    expect(run.candidates.map((c) => c.id)).toEqual(run.drafts.map((d) => d.candidateId));
    for (const d of run.drafts) expect(d.headline).toMatch(/^\[TEST\] /);
  });

  it("drafts in the fixed format that pass the checks blocking approval (no advice, no hype)", () => {
    for (const d of run.drafts) {
      expect(bodyFormatProblems(d.body)).toEqual([]);
      const checks = runDraftChecks(
        { ...d, claimIdsUsed: ["edit"] },
        { allowedText: "", givenIds: ["edit"], copySources: [d.headline] },
      ).filter((c) => ["no_advice", "no_hype", "figures", "lengths"].includes(c.check));
      expect(checks.filter((c) => !c.passed)).toEqual([]);
    }
  });
});
