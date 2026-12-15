// The AI duplicate check before verification: a repeat of one event is set aside before its
// searches are spent, and checked after all when the story kept for it can't be drafted.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CandidateReport, ResearchRun } from "@/features/research/types";
import { candidate } from "./fixtures";

vi.mock("@/features/research/gemini", () => ({ findDuplicateStories: vi.fn() }));
vi.mock("@/lib/db", () => ({
  db: () => ({ article: { findMany: vi.fn(async () => recentRows) } }),
}));
let recentRows: { headline: string; createdAt: Date }[] = [];

const { dedupBeforeVerify, releaseAiTwins } = await import("@/features/research/verify-dedup");
const gemini = await import("@/features/research/gemini");
const { FetchError } = await import("@/lib/safe-fetch");

const queued = (id: string, headline: string): CandidateReport =>
  candidate({ id, headline, status: "queued", statusReason: "Waiting for verification." });

const run = (candidates: CandidateReport[]) =>
  ({
    runId: "00000000-0000-0000-0000-000000000001",
    candidates,
    draftQueue: [],
    drafts: [],
    warnings: [],
    errorCounts: {},
  }) as unknown as ResearchRun;

beforeEach(() => {
  vi.clearAllMocks();
  recentRows = [];
});

describe("AI duplicate check before verification", () => {
  it("sets aside the later report of one event and frees its place", async () => {
    vi.mocked(gemini.findDuplicateStories).mockResolvedValue([
      { id: "b", sameAs: "a", reason: "Both report SEBI's algo trading framework." },
    ]);
    const a = queued("a", "SEBI tightens rules for retail algo trading");
    const b = queued("b", "SEBI's new framework for algo trading");
    const c = queued("c", "RBI imposes penalty on Axis Bank");
    const r = run([a, b, c]);
    expect(await dedupBeforeVerify(r, [a, b, c], {} as never)).toBe(1);
    expect(gemini.findDuplicateStories).toHaveBeenCalledTimes(1);
    const input = vi.mocked(gemini.findDuplicateStories).mock.calls[0]![0];
    expect(input.stories.map((s) => [s.id, s.mainClaim])).toEqual([
      ["a", ""],
      ["b", ""],
      ["c", ""],
    ]);
    expect(a.status).toBe("queued");
    expect(c.status).toBe("queued");
    expect(b).toMatchObject({ status: "already_covered", aiDuplicateOf: "a", coveredBy: "a" });
    expect(b.statusReason).toMatch(/AI duplicate check.*searches were saved/);
    expect(b.draftBlock).toBeUndefined();
  });

  it("sets aside a story an article of the last few days already wrote", async () => {
    recentRows = [{ headline: "TVS Motor Q2 profit jumps 52%", createdAt: new Date() }];
    vi.mocked(gemini.findDuplicateStories).mockResolvedValue([
      { id: "a", sameAs: "r1", reason: "TVS Motor's Q2 results." },
    ]);
    const a = queued("a", "TVS Motor revenue rises 30% in Q2");
    const r = run([a]);
    await dedupBeforeVerify(r, [a], {} as never);
    expect(a.status).toBe("already_covered");
    expect(a.statusReason).toMatch(/TVS Motor Q2 profit jumps 52%/);
    expect(a.aiDuplicateOf).toBeUndefined(); // nothing in this run to wait for
  });

  it("verifies everything when the check fails, with one warning", async () => {
    vi.mocked(gemini.findDuplicateStories).mockRejectedValue(
      new FetchError("bad_response", "Gemini returned invalid JSON"),
    );
    const a = queued("a", "SEBI tightens rules for retail algo trading");
    const b = queued("b", "SEBI's new framework for algo trading");
    const r = run([a, b]);
    expect(await dedupBeforeVerify(r, [a, b], {} as never)).toBe(0);
    expect([a.status, b.status]).toEqual(["queued", "queued"]);
    expect(r.warnings.join(" ")).toMatch(/before verification failed/);
    expect(r.errorCounts["gemini:bad_response"]).toBe(1);
  });

  it("passes a spent budget on, so verification stops the pass", async () => {
    vi.mocked(gemini.findDuplicateStories).mockRejectedValue(
      new FetchError("budget", "Gemini budget for this pass is used"),
    );
    const a = queued("a", "x");
    const b = queued("b", "y");
    await expect(dedupBeforeVerify(run([a, b]), [a, b], {} as never)).rejects.toThrow(/budget/);
  });

  it("queues the set-aside report again when the story kept for it can't be drafted", () => {
    const a = candidate({ id: "a", headline: "SEBI algo rules", status: "unverified" });
    const b = candidate({ id: "b", status: "already_covered", aiDuplicateOf: "a", coveredBy: "a" });
    const r = run([a, b]);
    expect(releaseAiTwins(r, a)).toBe(1);
    expect(b.status).toBe("queued");
    expect(b.aiDuplicateOf).toBeUndefined();
    expect(b.statusReason).toMatch(/can't be drafted/);
  });

  it("keeps it set aside when the kept story's event was already written", () => {
    const a = candidate({ id: "a", status: "already_covered" });
    const b = candidate({ id: "b", status: "already_covered", aiDuplicateOf: "a" });
    expect(releaseAiTwins(run([a, b]), a)).toBe(0);
    expect(b.status).toBe("already_covered");
  });
});
