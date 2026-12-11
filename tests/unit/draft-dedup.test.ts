// The AI duplicate check before drafting: which story stays is decided by code, never the AI.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ClaimAssessment } from "@/features/research/types";
import { candidate } from "./fixtures";

vi.mock("@/features/research/gemini", () => ({ findDuplicateStories: vi.fn() }));
vi.mock("@/lib/db", () => ({
  db: () => ({ article: { findMany: vi.fn(async () => recentRows) } }),
}));
let recentRows: { headline: string; createdAt: Date }[] = [];

const { applyDuplicates, checkDuplicates, dedupPool, releaseCovered } =
  await import("@/features/research/draft-dedup");
const gemini = await import("@/features/research/gemini");
const { FetchError } = await import("@/lib/safe-fetch");

const claim = (text: string): ClaimAssessment => ({
  id: "k1",
  claim: text,
  type: "regulation",
  status: "verified",
  materiality: "high",
  authority: "SEBI",
  authorityKind: "regulator",
  figures: [],
  stage: "not_applicable",
  links: [],
  evidenceUrls: [],
  explanation: "",
  gaps: "",
  basis: "fact",
});

// Figure-less regulator news: the rules give these no event key, so only the AI can pair them.
const story = (id: string, headline: string, score: number) =>
  candidate({
    id,
    headline,
    status: "verified",
    verificationScore: score,
    claims: [claim(headline)],
  });

const run = (candidates: ReturnType<typeof story>[]) =>
  ({
    runId: "00000000-0000-0000-0000-000000000001",
    candidates,
    draftQueue: [],
    drafts: [],
    warnings: [],
    errorCounts: {},
  }) as unknown as Parameters<typeof checkDuplicates>[0];

beforeEach(() => {
  vi.clearAllMocks();
  recentRows = [];
});

describe("AI duplicate check before drafting", () => {
  it("keeps the better story of a pair and names it on the other", () => {
    const a = story("a", "SEBI tightens rules for retail algo trading", 90);
    const b = story("b", "SEBI's new framework for algo trading by retail investors", 70);
    const c = story("c", "RBI imposes penalty on Axis Bank", 60);
    const pool = dedupPool({ candidates: [b, c, a] });
    expect(pool.map((x) => x.id)).toEqual(["a", "b", "c"]); // best evidence first
    // The AI points the better story at the weaker one: the better one still stays.
    const dropped = applyDuplicates(
      pool,
      [{ id: "a", sameAs: "b", reason: "Same SEBI algo rules" }],
      [],
    );
    expect(dropped).toEqual(["b"]);
    expect(b.draftBlock).toMatch(
      /Same event as “SEBI tightens rules for retail algo trading” in this run/,
    );
    expect(b.coveredBy).toBe("a");
    expect(a.draftBlock).toBeUndefined();
    expect(c.draftBlock).toBeUndefined();
  });

  it("drops a story already written in the last days, and ignores made-up ids", () => {
    const a = story("a", "SEBI tightens rules for retail algo trading", 90);
    const recent = [
      {
        headline: "SEBI brings framework for retail algo trading",
        createdAt: new Date("2026-12-10T05:00:00Z"),
      },
    ];
    const dropped = applyDuplicates(
      [a],
      [
        { id: "a", sameAs: "r1", reason: "Same SEBI framework" },
        { id: "zz", sameAs: "a", reason: "unknown story" },
        { id: "a", sameAs: "r9", reason: "unknown article" },
      ],
      recent,
    );
    expect(dropped).toEqual(["a"]);
    expect(a.draftBlock).toMatch(/written 2026-12-10/);
    expect(a.coveredBy).toBeUndefined(); // nothing in this run to fall back on
  });

  it("never drops a story that is already drafted", () => {
    const a = story("a", "SEBI tightens rules for retail algo trading", 60);
    a.draftId = "d1";
    const b = story("b", "SEBI's new algo trading framework", 90);
    const dropped = applyDuplicates(
      dedupPool({ candidates: [a, b] }),
      [{ id: "a", sameAs: "b", reason: "same" }],
      [],
    );
    expect(dropped).toEqual(["b"]); // the drafted one comes first and stays
  });

  it("releases the dropped twin when the kept story's draft fails", () => {
    const a = story("a", "SEBI tightens rules for retail algo trading", 90);
    const b = story("b", "SEBI's new algo trading framework", 70);
    const r = run([a, b]);
    applyDuplicates(dedupPool(r), [{ id: "b", sameAs: "a", reason: "same" }], []);
    expect(releaseCovered(r, "a")).toBe(true);
    expect(b.draftBlock).toBeUndefined();
    expect(r.draftQueue.map((q) => q.candidateId)).toContain("b");
  });

  it("frees an already-covered report for 'Verify this story' when its twin's draft fails", () => {
    const a = story("a", "TVS Motor Q2 profit jumps 52%", 90);
    const b = candidate({ id: "b", status: "already_covered", coveredBy: "a" });
    const r = run([a, b]);
    releaseCovered(r, "a");
    expect(b.status).toBe("not_processed");
    expect(b.statusReason).toMatch(/Verify this story/);
  });

  it("calls the AI once, then not again for the same stories", async () => {
    vi.mocked(gemini.findDuplicateStories).mockResolvedValue([
      { id: "b", sameAs: "a", reason: "same" },
    ]);
    const r = run([
      story("a", "SEBI tightens rules for retail algo trading", 90),
      story("b", "SEBI's new algo trading framework", 70),
    ]);
    await checkDuplicates(r, {} as never);
    await checkDuplicates(r, {} as never);
    expect(gemini.findDuplicateStories).toHaveBeenCalledTimes(1);
    expect(r.draftQueue.map((q) => q.candidateId)).toEqual(["a"]);
  });

  it("drafts with the rules only when the check fails, with one warning", async () => {
    vi.mocked(gemini.findDuplicateStories).mockRejectedValue(
      new FetchError("bad_response", "Gemini returned invalid JSON"),
    );
    const r = run([
      story("a", "SEBI tightens rules for retail algo trading", 90),
      story("b", "RBI imposes penalty on Axis Bank", 70),
    ]);
    await checkDuplicates(r, {} as never);
    expect(r.warnings.join(" ")).toMatch(/AI duplicate check failed .*rules only/);
    expect(r.errorCounts["gemini:bad_response"]).toBe(1);
    expect(r.candidates.every((c) => !c.draftBlock)).toBe(true);
  });
});
