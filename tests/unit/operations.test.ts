// The operation journal against the QA database, through the real Gemini and Tavily request code
// with `fetch` replaced by fake providers (no request leaves the machine, no credits are spent):
// reuse on duplicate delivery, budget reservation, failures, crashes, lock loss and cancellation,
// and drafts persisted as soon as Gemini returns them.
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { ResearchRun } from "@/features/research/types";
import type { ServerEnv } from "@/lib/env";
import { formattedBody, candidate, record } from "./fixtures";
import { hasDb } from "./qa-db";

const store = await import("@/features/research/run-store");
const ops = await import("@/features/research/operations");
const { searchOfficial } = await import("@/features/research/tavily");
const { draftArticle } = await import("@/features/research/gemini");
const { draftStep } = await import("@/features/research/draft");
const { PARTIAL_REASON } = await import("@/features/research/draft-score");
const { FetchError } = await import("@/lib/safe-fetch");
const { db } = await import("@/lib/db");

const ids: string[] = [];
const env: ServerEnv = {
  TAVILY_API_KEY: "fake",
  GEMINI_API_KEY: "fake",
  GEMINI_MODEL_FAST: "f",
  GEMINI_MODEL_REASONING: "r",
  NEWS_RESEARCH_MAX_VERIFY: 12,
};

// ---------- fake providers ----------

const DRAFT = {
  headline: "Equitas SFB CEO resigns: report",
  summary:
    "The chief executive of Equitas Small Finance Bank has resigned, according to media reports.",
  // In the fixed body format: a body with holes is drafted again (draft.ts).
  body: formattedBody(
    "According to media reports, Equitas Small Finance Bank chief executive P N Vasudevan resigned on October 29.",
  ),
  seoTitle: "Equitas SFB CEO resigns: report",
  seoDescription: "Equitas Small Finance Bank's CEO has resigned, according to media reports.",
  category: "Company announcements",
  tags: ["Equitas SFB", "leadership"],
  claimIdsUsed: ["P1"],
};

/** Responses by provider; `onCall` runs when a request arrives (fault injection). */
const fake = {
  tavilyStatus: [] as number[], // statuses to return first, then 200
  onCall: null as null | ((provider: "tavily" | "gemini") => Promise<void> | void),
  calls: { tavily: 0, gemini: 0 },
};

function fakeFetch(url: string | URL | Request): Promise<Response> {
  const provider = String(url).includes("tavily") ? "tavily" : "gemini";
  fake.calls[provider]++;
  return Promise.resolve(fake.onCall?.(provider)).then(() => {
    if (provider === "tavily") {
      const status = fake.tavilyStatus.shift() ?? 200;
      if (status !== 200) return new Response("{}", { status });
      return Response.json({
        results: [{ url: "https://www.bseindia.com/x.pdf", title: "Filing", content: "c" }],
      });
    }
    return Response.json({
      candidates: [{ content: { parts: [{ text: JSON.stringify(DRAFT) }] }, finishReason: "STOP" }],
      usageMetadata: { promptTokenCount: 900, candidatesTokenCount: 300, totalTokenCount: 1200 },
    });
  });
}

// ---------- helpers ----------

function makeRun(overrides: Partial<ResearchRun> = {}): ResearchRun {
  const runId = randomUUID();
  ids.push(runId);
  return {
    runId,
    sourceIds: [],
    window: { start: "", end: "" },
    stage: "processing",
    currentStep: null,
    stageDetail: "",
    startedAt: new Date().toISOString(),
    finishedAt: null,
    draftTarget: 10,
    coverage: [],
    items: [],
    excluded: [],
    topicCounts: {},
    draftQueue: [],
    counts: { searchesUsed: 0, aiCallsUsed: 0, drafts: 0 } as ResearchRun["counts"],
    candidates: [],
    drafts: [],
    warnings: [],
    errorCounts: {},
    timings: [],
    shortfallReasons: [],
    error: null,
    ...overrides,
  };
}

/** Runs `fn` as a step holding the run (a fresh lock token, like one worker's step). */
async function asStep<T>(runId: string, fn: () => Promise<T>): Promise<T> {
  const lock = (await store.claimStep(runId, 60_000))!;
  expect(lock).toBeTruthy();
  try {
    return await store.runWithLock(runId, lock, 60_000, fn);
  } finally {
    await store.releaseStep(runId, lock);
  }
}

/** The step lock is lost: it expires and another holder claims the run. Returns the new token. */
async function takeOver(runId: string): Promise<string> {
  await db()
    .$executeRaw`UPDATE "ResearchRun" SET "stepLockUntil" = (now() AT TIME ZONE 'UTC') - interval '1 second' WHERE id = ${runId}::uuid`;
  return (await store.claimStep(runId, 60_000))!;
}

/** A restarted process: no in-flight calls remembered from the one that died. */
const restart = () =>
  (globalThis as { __operationsInflight?: Map<string, unknown> }).__operationsInflight?.clear();

const rows = (runId: string) =>
  db().operationResult.findMany({ where: { runId }, orderBy: { createdAt: "asc" } });

const ledger = (
  runId: string,
  over: Partial<import("@/features/research/operations").Ledger> = {},
) => ({
  runId,
  stage: "verify" as const,
  passId: "pass-1",
  limits: { tavily: 5, gemini: 5 },
  ...over,
});
const tavily = (l: ReturnType<typeof ledger>) => ({
  apiKey: "fake",
  spendCall: () => {},
  ledger: l,
});
const search = (l: ReturnType<typeof ledger>, query = "TVS Motor results") =>
  searchOfficial({ query, domains: ["bseindia.com"] }, tavily(l));

beforeEach(() => {
  Object.assign(fake, { tavilyStatus: [], onCall: null, calls: { tavily: 0, gemini: 0 } });
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
});
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => {
  if (hasDb) await db().researchRun.deleteMany({ where: { id: { in: ids } } }); // cascades
});

describe.skipIf(!hasDb)("operation journal (PostgreSQL)", () => {
  it("reuses a completed operation on duplicate delivery instead of calling the provider again", async () => {
    const run = makeRun();
    await store.createRun(run);
    const first = await asStep(run.runId, () => search(ledger(run.runId)));
    const again = await asStep(run.runId, () => search(ledger(run.runId))); // the step, delivered twice
    expect(again).toEqual(first);
    expect(fake.calls.tavily).toBe(1);
    const [row] = await rows(run.runId);
    expect(row).toMatchObject({ status: "completed", attempts: 1, uncertain: 0 });
  });

  it("gives a changed input, another pass or another stage a distinct operation identity", async () => {
    const run = makeRun();
    await store.createRun(run);
    const l = ledger(run.runId);
    const key = (lg: typeof l, body: unknown) => ops.operationKey(lg, "tavily", body).key;
    expect(key(l, { q: 1, d: ["a"] })).toBe(key(l, { d: ["a"], q: 1 })); // key order irrelevant
    expect(key(l, { q: 1 })).not.toBe(key(l, { q: 2 }));
    expect(key(l, { q: 1 })).not.toBe(key({ ...l, passId: "pass-2" }, { q: 1 }));
    expect(key(l, { q: 1 })).not.toBe(key({ ...l, stage: "draft" }, { q: 1 }));
    await asStep(run.runId, async () => {
      await search(l, "TVS Motor results");
      await search(l, "TVS Motor results Q2"); // materially different: called, not reused
    });
    expect(fake.calls.tavily).toBe(2);
    expect(await rows(run.runId)).toHaveLength(2);
  });

  it("shares one provider call between identical requests made at the same time", async () => {
    const run = makeRun();
    await store.createRun(run);
    const l = ledger(run.runId);
    await asStep(run.runId, () => Promise.all([search(l), search(l), search(l)]));
    expect(fake.calls.tavily).toBe(1);
    expect((await rows(run.runId))[0]).toMatchObject({ attempts: 1, status: "completed" });
  });

  it("returns another holder's result when the operation completes between the check and the reservation", async () => {
    const run = makeRun();
    await store.createRun(run);
    const l = ledger(run.runId);
    const out = z.object({ n: z.number() });
    const result = await asStep(run.runId, () =>
      ops.runOperation(l, "gemini", { req: 1 }, out, async (reserve) => {
        // Another worker completes the very same operation right now.
        const { key, inputHash } = ops.operationKey(l, "gemini", { req: 1 });
        await db().operationResult.create({
          data: {
            key,
            inputHash,
            runId: run.runId,
            passId: l.passId,
            stage: l.stage,
            provider: "gemini",
            status: "completed",
            attempts: 1,
            result: { n: 7 },
          },
        });
        await reserve();
        throw new Error("the provider must not be called");
      }),
    );
    expect(result).toEqual({ n: 7 });
    expect((await rows(run.runId))[0]).toMatchObject({ attempts: 1, status: "completed" });
  });

  it("enforces the budget from reserved attempts: retries count, failures are never refunded", async () => {
    const run = makeRun();
    await store.createRun(run);
    const l = ledger(run.runId, { limits: { tavily: 4 } });
    fake.tavilyStatus = [503, 503]; // two failed attempts, then success
    await asStep(run.runId, async () => {
      await search(l, "a"); // 3 attempts
      await search(l, "b"); // 4th attempt
      await expect(search(l, "c")).rejects.toMatchObject({ kind: "budget" });
    });
    expect(fake.calls.tavily).toBe(4); // the refused call never reached the provider
    expect((await rows(run.runId)).map((r) => r.attempts)).toEqual([3, 1]);
    // A new verification pass has its own budget; a per-run stage (discovery) does not.
    await asStep(run.runId, () => search({ ...l, passId: "pass-2" }, "c"));
    expect(fake.calls.tavily).toBe(5);
    const discover = ledger(run.runId, { stage: "discover", limits: { tavily: 1 }, perRun: true });
    await asStep(run.runId, () => search(discover, "d"));
    await expect(
      asStep(run.runId, () => search({ ...discover, passId: "pass-2" }, "e")),
    ).rejects.toMatchObject({ kind: "budget" });
  });

  it("never lets parallel calls of one step take more than the budget", async () => {
    const run = makeRun();
    await store.createRun(run);
    const l = ledger(run.runId, { limits: { tavily: 3 } });
    const results = await asStep(run.runId, () =>
      Promise.allSettled(["a", "b", "c", "d", "e", "f"].map((q) => search(l, q))),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    expect(fake.calls.tavily).toBe(3);
  });

  it("records a failed operation and calls again on retry, counting both attempts", async () => {
    const run = makeRun();
    await store.createRun(run);
    const l = ledger(run.runId);
    fake.tavilyStatus = [400];
    await expect(asStep(run.runId, () => search(l))).rejects.toBeInstanceOf(FetchError);
    expect((await rows(run.runId))[0]).toMatchObject({
      status: "failed",
      attempts: 1,
      error: "Tavily rejected the request (400)",
    });
    await asStep(run.runId, () => search(l));
    expect((await rows(run.runId))[0]).toMatchObject({
      status: "completed",
      attempts: 2,
      uncertain: 0,
    });
  });

  it("crash after the reservation, before the provider is called: the retry calls once, and the lost attempt stays counted as uncertain", async () => {
    const run = makeRun();
    await store.createRun(run);
    const l = ledger(run.runId);
    const out = z.object({ n: z.number() });
    const lock = (await store.claimStep(run.runId, 60_000))!;
    // The worker reserves, then dies (its promise never settles, nothing more is written).
    void store.runWithLock(run.runId, lock, 60_000, () =>
      ops.runOperation(l, "gemini", { req: 2 }, out, async (reserve) => {
        await reserve();
        return new Promise(() => {});
      }),
    );
    await vi.waitFor(async () => expect(await rows(run.runId)).toHaveLength(1));
    expect((await rows(run.runId))[0]).toMatchObject({ status: "pending", attempts: 1 });
    restart(); // a restarted process has no memory of the dead call
    const token = await takeOver(run.runId);
    let providerCalls = 0;
    const value = await store.runWithLock(run.runId, token, 60_000, () =>
      ops.runOperation(l, "gemini", { req: 2 }, out, async (reserve) => {
        await reserve();
        providerCalls++;
        return { value: { n: 1 } };
      }),
    );
    expect(value).toEqual({ n: 1 });
    expect(providerCalls).toBe(1);
    expect((await rows(run.runId))[0]).toMatchObject({
      status: "completed",
      attempts: 2,
      uncertain: 1,
    });
  });

  it("crash after the provider answered, before the result was recorded: the call is repeated and both attempts count (the documented uncertainty window)", async () => {
    const run = makeRun();
    await store.createRun(run);
    const l = ledger(run.runId);
    const lock = (await store.claimStep(run.runId, 60_000))!;
    // The provider answers, then the worker dies before recording the result.
    let answered = false;
    vi.mocked(fetch).mockImplementationOnce(async (url) => {
      const res = await fakeFetch(url as string);
      answered = true;
      return new Promise<Response>(() => void res); // the response is never processed
    });
    void store.runWithLock(run.runId, lock, 60_000, () => search(l));
    await vi.waitFor(() => expect(answered).toBe(true));
    restart();
    const token = await takeOver(run.runId);
    await store.runWithLock(run.runId, token, 60_000, () => search(l));
    expect(fake.calls.tavily).toBe(2); // repeated: neither provider supports idempotency keys
    expect((await rows(run.runId))[0]).toMatchObject({
      status: "completed",
      attempts: 2,
      uncertain: 1,
    });
  });

  it("crash after the result was recorded: the retry reuses it", async () => {
    const run = makeRun();
    await store.createRun(run);
    const l = ledger(run.runId);
    const lock = (await store.claimStep(run.runId, 60_000))!;
    await store.runWithLock(run.runId, lock, 60_000, () => search(l));
    // The worker dies before saving the run snapshot; another takes over.
    const token = await takeOver(run.runId);
    await store.runWithLock(run.runId, token, 60_000, () => search(l));
    expect(fake.calls.tavily).toBe(1);
    expect((await rows(run.runId))[0]).toMatchObject({ attempts: 1, uncertain: 0 });
  });

  it("sends nothing once the run is cancelled or the step lost its lock", async () => {
    const run = makeRun();
    await store.createRun(run);
    const l = ledger(run.runId);
    const lock = (await store.claimStep(run.runId, 60_000))!;
    await takeOver(run.runId);
    await expect(
      store.runWithLock(run.runId, lock, 60_000, () => search(l, "a")),
    ).rejects.toBeInstanceOf(store.LockLostError);
    await db().researchRun.update({ where: { id: run.runId }, data: { stage: "cancelled" } });
    await expect(search(l, "b")).rejects.toMatchObject({
      kind: "budget",
      message: "The research run was stopped",
    });
    expect(fake.calls.tavily).toBe(0);
    expect(await rows(run.runId)).toHaveLength(0); // nothing reserved
  });

  it("records Gemini's token usage with the completed operation", async () => {
    const run = makeRun();
    await store.createRun(run);
    const l = ledger(run.runId);
    await asStep(run.runId, () =>
      draftArticle({} as Parameters<typeof draftArticle>[0], {
        apiKey: "fake",
        model: "r",
        spendCall: () => {},
        ledger: l,
      }),
    );
    const [row] = await rows(run.runId);
    expect(row?.usage).toEqual({
      promptTokenCount: 900,
      candidatesTokenCount: 300,
      totalTokenCount: 1200,
      // What it cost: an unknown model "r" at $1.50 / $7.50 per 1M tokens in / out.
      costMicroUsd: 900 * 1.5 + 300 * 7.5,
    });
    expect(JSON.stringify(row)).not.toContain("fake"); // the API key is never stored
  });
});

// ---------- drafting ----------

const story = candidate({
  id: "c1",
  status: "partially_verified",
  verificationScore: 4,
  claims: [
    {
      id: "c1-k1",
      claim: "Equitas SFB CEO P N Vasudevan resigned on October 29",
      type: "leadership_change",
      status: "partially_verified",
      materiality: "high",
      authority: "Equitas Small Finance Bank",
      figures: ["October 29"],
      stage: "not_applicable",
      links: [{ evidenceId: "c1-e1", relation: "supports" }],
      evidenceUrls: [],
      explanation: "Only independent news reports support it, not an official source.",
      gaps: "",
    },
  ],
  evidence: [
    record({
      id: "c1-e1",
      kind: "secondary",
      sourceType: "independent_news",
      organisation: "cnbctv18.com",
      url: "https://www.cnbctv18.com/x",
      retrieval: "snippet",
      excerpt: "Equitas SFB CEO P N Vasudevan resigned on October 29.",
    }),
  ],
});

const draftingRun = () =>
  makeRun({
    stage: "drafting",
    // Already seen by the duplicate check (draft-dedup.ts) and already measured for trending
    // (trending.ts): these tests count draft calls only.
    candidates: [
      {
        ...structuredClone(story),
        dedupChecked: true,
        trend: { googlePublishers: null, googleTrends: false, score: 1 },
      },
    ],
    draftQueue: [
      {
        candidateId: "c1",
        rank: 1,
        headline: story.headline,
        verificationScore: 4,
        readiness: "needs_recheck",
        reason: PARTIAL_REASON,
      },
    ],
  });

describe.skipIf(!hasDb)("drafting with the journal (PostgreSQL)", () => {
  it("saves a draft as soon as Gemini returns it, before the step ends", async () => {
    const run = draftingRun();
    await store.createRun(run);
    await asStep(run.runId, async () => {
      await draftStep(run, env); // the step's own final save is never made here
    });
    const saved = await store.getRun(run.runId);
    expect(saved?.drafts.map((d) => d.candidateId)).toEqual(["c1"]);
    expect(saved?.passIds?.draft).toBeTruthy();
    expect(fake.calls.gemini).toBe(1);
  });

  it("reuses the journaled draft when the step is repeated after a crash, and leaves editors' articles alone", async () => {
    const run = draftingRun();
    await store.createRun(run);
    const article = await db().article.create({
      data: {
        runId: run.runId,
        candidateId: "c9",
        headline: "Editor's headline",
        summary: "s",
        body: "b",
        seoTitle: "t",
        seoDescription: "d",
        category: "Company announcements",
        tags: [],
        checks: [],
        version: 4,
      },
    });
    // Gemini answers, then the worker loses the run before saving its snapshot (crash/takeover).
    fake.onCall = async () => {
      fake.onCall = null;
      await takeOver(run.runId);
    };
    const lock = (await store.claimStep(run.runId, 60_000))!;
    await store.runWithLock(run.runId, lock, 60_000, () => draftStep(run, env));
    expect((await store.getRun(run.runId))?.drafts).toEqual([]); // the stale save was refused
    // The next holder repeats the step from the saved snapshot.
    await db().researchRun.update({
      where: { id: run.runId },
      data: { stepLockUntil: null, stepLockToken: null },
    });
    const fresh = (await store.getRun(run.runId))!;
    await asStep(run.runId, () => draftStep(fresh, env));
    expect(fake.calls.gemini).toBe(1); // reused, not generated again
    expect((await store.getRun(run.runId))?.drafts.map((d) => d.headline)).toEqual([
      DRAFT.headline,
    ]);
    const after = await db().article.findUniqueOrThrow({ where: { id: article.id } });
    expect(after).toMatchObject({ headline: "Editor's headline", version: 4 });
  });

  it("drafts again in a new drafting pass (an editor's retry), within that pass's own budget", async () => {
    const run = draftingRun();
    await store.createRun(run);
    await asStep(run.runId, () => draftStep(run, env));
    const firstPass = run.passIds?.draft;
    // An editor's "retry drafting" for the story starts a new pass.
    run.drafts = [];
    delete run.draftPass;
    await asStep(run.runId, () => draftStep(run, env));
    expect(run.passIds?.draft).not.toBe(firstPass);
    expect(fake.calls.gemini).toBe(2);
  });
});
