// Integration test against the QA database (TEST_DATABASE_URL, see tests/setup); skipped without one.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ResearchDraft, ResearchRun, StoryFlag } from "@/features/research/types";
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
  flags: StoryFlag[] = [],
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
    flags,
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

  it("records who did what: opened, edited, marked ready (with confirmations), reopened", async () => {
    const a = (await store.articleForDraft(await makeRun("partially_verified"), "c1", userId))!;
    expect(a.history).toMatchObject([
      { kind: "created", version: 1, userName: "Test Editor", note: "Opened from the AI draft" },
    ]);
    const edited = { ...fieldsOf(a), summary: "TVS Motor Company's quarterly profit rose 52%." };
    expect((await store.saveArticle(a.id, { ...edited, version: 1 }, userId)).ok).toBe(true);
    // A save that changes nothing records nothing.
    expect((await store.saveArticle(a.id, { ...edited, version: 2 }, userId)).ok).toBe(true);
    const ready = await store.saveArticle(
      a.id,
      { ...edited, version: 3, status: "ready", confirmPartial: true },
      userId,
    );
    expect(ready.ok).toBe(true);
    const reopened = await store.saveArticle(
      a.id,
      { ...edited, headline: "TVS Motor Q2 profit rises 52%", version: 4 },
      userId,
    );
    expect(reopened.ok && reopened.article.status).toBe("draft");
    const history = reopened.ok ? reopened.article.history : [];
    expect(history.map((e) => [e.kind, e.version])).toEqual([
      ["created", 1],
      ["saved", 2],
      ["ready", 4],
      ["reopened", 5],
    ]);
    expect(history[2]!.note).toBe("Confirmed the partially verified claims.");
    expect(history[3]!.note).toBe("Text changed after it was approved.");
    expect(history.every((e) => e.userName === "Test Editor")).toBe(true);
  });

  it("needs a reason to reject, records it, and records the restore", async () => {
    const a = (await store.articleForDraft(await makeRun(), "c1", userId))!;
    expect(
      await store.saveArticle(a.id, { ...fieldsOf(a), version: 1, status: "rejected" }, userId),
    ).toMatchObject({ ok: false, status: 422 });
    const rejected = await store.saveArticle(
      a.id,
      { ...fieldsOf(a), version: 1, status: "rejected", reason: "Old news: filed last week" },
      userId,
    );
    expect(rejected).toMatchObject({ ok: true, article: { status: "rejected" } });
    const restored = await store.saveArticle(
      a.id,
      { ...fieldsOf(a), version: 2, status: "draft" },
      userId,
    );
    const history = restored.ok ? restored.article.history : [];
    expect(history.slice(1).map((e) => [e.kind, e.note])).toEqual([
      ["rejected", "Old news: filed last week"],
      ["restored", ""],
    ]);
  });

  it("needs the editor to confirm verification's warnings before marking ready", async () => {
    const flag: StoryFlag = {
      kind: "old_news",
      note: "The official source is dated 2026-10-20, 8 days before this story.",
    };
    const runId = await makeRun("verified", [flag]);
    const a = (await store.articleForDraft(runId, "c1", userId))!;
    const context = await store.getArticleContext(a);
    expect(context!.warnings).toEqual([flag.note]);
    expect(
      await store.saveArticle(a.id, { ...fieldsOf(a), version: 1, status: "ready" }, userId),
    ).toMatchObject({ ok: false, status: 422, message: expect.stringContaining("warnings") });
    const ready = await store.saveArticle(
      a.id,
      { ...fieldsOf(a), version: 1, status: "ready", confirmWarnings: true },
      userId,
    );
    expect(ready.ok && ready.article.history.at(-1)).toMatchObject({
      kind: "ready",
      note: "Confirmed 1 verification warning.",
    });
    const listed = (await store.listArticles(runId))[0]!;
    expect(listed).toMatchObject({ status: "ready", approvedByName: "Test Editor" });
    expect(listed.approvedAt).not.toBeNull();
  });

  it("test publishes to /news with a unique slug, shows the saved text, and takes it off", async () => {
    const a = (await store.articleForDraft(await makeRun(), "c1", userId))!;
    const b = (await store.articleForDraft(await makeRun(), "c1", userId))!; // same headline
    const onA = await store.setTestPage(a.id, true, userId);
    const onB = await store.setTestPage(b.id, true, userId);
    expect(onA.ok && onB.ok).toBe(true);
    const slugA = onA.ok ? onA.article.testPage!.slug : "";
    const slugB = onB.ok ? onB.article.testPage!.slug : "";
    expect(slugA).toMatch(/^tvs-motor-q2-net-profit-rises-52-percent/);
    expect(slugB).toBe(`${slugA}-2`);
    // Publishing again keeps the address; the history records it.
    const again = await store.setTestPage(a.id, true, userId);
    expect(again.ok && again.article.testPage!.slug).toBe(slugA);
    expect(again.ok && again.article.history.at(-1)).toMatchObject({
      kind: "test_published",
      note: `/news/${slugA}`,
    });

    const page = await store.getTestPage(slugA);
    expect(page?.article.id).toBe(a.id);
    expect(page?.sourceHtml).toContain("Source:");
    expect(page?.disclaimer).toContain("not investment advice");
    expect((await store.listTestPages()).some((p) => p.slug === slugA)).toBe(true);

    const off = await store.setTestPage(a.id, false, userId);
    expect(off.ok && off.article.testPage).toBeNull();
    expect(await store.getTestPage(slugA)).toBeNull();
    expect(await store.getTestPage("../etc")).toBeNull();
  });

  it("won't test publish a rejected article", async () => {
    const a = (await store.articleForDraft(await makeRun(), "c1", userId))!;
    await store.saveArticle(
      a.id,
      { ...fieldsOf(a), version: 1, status: "rejected", reason: "Old news" },
      userId,
    );
    expect(await store.setTestPage(a.id, true, userId)).toMatchObject({ ok: false, status: 422 });
  });
});
