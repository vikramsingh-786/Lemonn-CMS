// Integration test against the QA database (TEST_DATABASE_URL, see tests/setup); skipped without one.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ResearchDraft, ResearchRun } from "@/features/research/types";
import { candidate, record } from "./fixtures";

import { hasDb } from "./qa-db";

const runStore = await import("@/features/research/run-store");
const store = await import("@/features/articles/store");
const { db } = await import("@/lib/db");
const runIds: string[] = [];
let userId = "";

const BODY =
  "According to the company's filing with BSE, TVS Motor Company's Q2 net profit rose 52% to Rs 1,377 crore. ".repeat(
    10,
  );

function draft(verificationStatus: ResearchDraft["verificationStatus"]): ResearchDraft {
  return {
    id: "d-c1",
    candidateId: "c1",
    headline: "TVS Motor Q2 net profit rises 52% to Rs 1,377 crore",
    summary: "TVS Motor Company's quarterly profit rose sharply, its filing shows.",
    body: BODY,
    seoTitle: "TVS Motor Q2 profit up 52%",
    seoDescription: "TVS Motor's Q2 net profit rose 52% to Rs 1,377 crore.",
    originalUrl: "https://www.livemint.com/x",
    publisher: "Mint Markets",
    sourcePublishedAt: null,
    officialEvidenceUrls: [],
    secondaryEvidenceUrls: [],
    verificationStatus,
    category: "Company announcements",
    tags: ["TVS Motor", "Q2 results"],
    claimEvidence: [],
    missingEvidenceWarnings: [],
    checks: [],
    readiness: "needs_recheck",
    readinessReason: "",
    model: "m",
    createdAt: "",
    researchedAt: "",
  };
}

async function makeRun(
  verificationStatus: ResearchDraft["verificationStatus"] = "verified",
): Promise<string> {
  const runId = randomUUID();
  runIds.push(runId);
  const story = candidate({
    id: "c1",
    status: verificationStatus,
    claims: [
      {
        id: "c1-k1",
        claim: "TVS Motor's Q2 net profit rose 52% to Rs 1,377 crore",
        type: "earnings",
        status: "verified",
        materiality: "high",
        authority: "TVS Motor Company",
        figures: ["52%", "Rs 1,377 crore"],
        stage: "not_applicable",
        links: [{ evidenceId: "c1-e1", relation: "supports" }],
        evidenceUrls: [],
        explanation: "",
        gaps: "",
      },
    ],
    evidence: [
      record({
        id: "c1-e1",
        excerpt: "Profit After Tax grew by 52% at Rs. 1,377 Crores in Q2 FY27.",
      }),
    ],
  });
  const run = {
    runId,
    sourceIds: [],
    window: { start: "", end: "" },
    stage: "completed",
    currentStep: null,
    stageDetail: "",
    startedAt: new Date().toISOString(),
    finishedAt: null,
    draftTarget: 10,
    coverage: [],
    items: [],
    excluded: [],
    draftQueue: [],
    topicCounts: {},
    counts: {} as ResearchRun["counts"],
    candidates: [story],
    drafts: [draft(verificationStatus)],
    warnings: [],
    errorCounts: {},
    timings: [],
    shortfallReasons: [],
    error: null,
  } satisfies ResearchRun;
  await runStore.createRun(run);
  return runId;
}

beforeAll(async () => {
  if (!hasDb) return;
  const u = await db().user.create({
    data: { email: `editor-${randomUUID()}@test.local`, name: "Test Editor", passwordHash: "x" },
  });
  userId = u.id;
});

afterAll(async () => {
  if (!hasDb) return;
  await db().researchRun.deleteMany({ where: { id: { in: runIds } } }); // cascades to articles
  await db().user.deleteMany({ where: { id: userId } });
});

const fieldsOf = (a: Awaited<ReturnType<typeof store.getArticle>>) => ({
  headline: a!.headline,
  summary: a!.summary,
  body: a!.body,
  seoTitle: a!.seoTitle,
  seoDescription: a!.seoDescription,
  category: a!.category,
  tags: a!.tags,
});

describe.skipIf(!hasDb)("article store (PostgreSQL)", () => {
  it("creates one article per draft from the AI draft, even when opened twice at once", async () => {
    const runId = await makeRun();
    const [a, b] = await Promise.all([
      store.articleForDraft(runId, "c1", userId),
      store.articleForDraft(runId, "c1", userId),
    ]);
    expect(a!.id).toBe(b!.id);
    expect(a).toMatchObject({
      status: "draft",
      version: 1,
      headline: draft("verified").headline,
      updatedByName: "Test Editor",
    });
    expect(a!.checks.map((c) => c.check)).toEqual([
      "figures",
      "no_copying",
      "no_advice",
      "no_hype",
      "traceable",
      "lengths",
    ]);
    expect(await store.articleForDraft(runId, "nope", userId)).toBeNull();
    expect(await store.articleForDraft("not-a-run", "c1", userId)).toBeNull();
  });

  it("re-checks edits: a number that isn't in the evidence fails, and blocks 'ready'", async () => {
    const a = (await store.articleForDraft(await makeRun(), "c1", userId))!;
    const invented = {
      ...fieldsOf(a),
      body: a.body + " Analysts expect revenue of Rs 9,999 crore.",
    };
    const saved = await store.saveArticle(a.id, { ...invented, version: 1 }, userId);
    expect(saved.ok).toBe(true);
    const figures = saved.ok && saved.article.checks.find((c) => c.check === "figures");
    expect(figures).toMatchObject({ passed: false, note: expect.stringContaining("9,999") });
    const ready = await store.saveArticle(
      a.id,
      { ...invented, version: 2, status: "ready" },
      userId,
    );
    expect(ready).toMatchObject({ ok: false, status: 422 });
  });

  it("marks a clean verified article ready, and sends it back to editing when its text changes", async () => {
    const a = (await store.articleForDraft(await makeRun(), "c1", userId))!;
    const ready = await store.saveArticle(
      a.id,
      { ...fieldsOf(a), version: 1, status: "ready" },
      userId,
    );
    expect(ready).toMatchObject({ ok: true, article: { status: "ready", version: 2 } });
    const edited = await store.saveArticle(
      a.id,
      { ...fieldsOf(a), headline: "TVS Motor Q2 profit rises 52%", version: 2 },
      userId,
    );
    expect(edited).toMatchObject({ ok: true, article: { status: "draft", version: 3 } });
  });

  it("needs the editor's confirmation to mark a partially verified story ready", async () => {
    const a = (await store.articleForDraft(await makeRun("partially_verified"), "c1", userId))!;
    expect(
      await store.saveArticle(a.id, { ...fieldsOf(a), version: 1, status: "ready" }, userId),
    ).toMatchObject({ ok: false, status: 422 });
    expect(
      await store.saveArticle(
        a.id,
        { ...fieldsOf(a), version: 1, status: "ready", confirmPartial: true },
        userId,
      ),
    ).toMatchObject({ ok: true });
  });

  it("refuses a save from a stale version (another tab saved first) and invalid input", async () => {
    const a = (await store.articleForDraft(await makeRun(), "c1", userId))!;
    expect((await store.saveArticle(a.id, { ...fieldsOf(a), version: 1 }, userId)).ok).toBe(true);
    expect(await store.saveArticle(a.id, { ...fieldsOf(a), version: 1 }, userId)).toMatchObject({
      ok: false,
      status: 409,
    });
    expect(
      await store.saveArticle(a.id, { ...fieldsOf(a), category: "Cricket", version: 2 }, userId),
    ).toMatchObject({ ok: false, status: 400 });
    expect(
      await store.saveArticle(randomUUID(), { ...fieldsOf(a), version: 1 }, userId),
    ).toMatchObject({ ok: false, status: 404 });
  });
});
