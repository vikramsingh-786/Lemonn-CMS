// Dashboard cards and the "Not reviewed yet" list, against the QA database (skipped without one).
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import type { ResearchDraft } from "@/features/research/types";
import { hasDb } from "./qa-db";

const runStore = await import("@/features/research/run-store");
const store = await import("@/features/articles/store");
const { newRun } = await import("@/features/research/discovery");
const { DEFAULT_SOURCES } = await import("@/features/dashboard/data");
const { db } = await import("@/lib/db");

const runIds: string[] = [];
afterAll(async () => {
  if (hasDb) await db().researchRun.deleteMany({ where: { id: { in: runIds } } });
});

const draft = (candidateId: string, headline: string) =>
  ({ id: `d-${candidateId}`, candidateId, headline, category: "Markets" }) as ResearchDraft;

async function makeRun(drafts: ResearchDraft[], createdAt?: Date): Promise<string> {
  const run = newRun(DEFAULT_SOURCES.slice(0, 1), { start: "", end: "" }, "Test");
  run.stage = "completed";
  run.drafts = drafts;
  runIds.push(run.runId);
  await runStore.createRun(run);
  if (createdAt)
    await db()
      .$executeRaw`UPDATE "ResearchRun" SET "createdAt" = ${createdAt} WHERE "id" = ${run.runId}::uuid`;
  return run.runId;
}

const article = (runId: string, candidateId: string, extra: object = {}) =>
  db().article.create({
    data: {
      runId,
      candidateId,
      headline: "H",
      summary: "S",
      body: "B",
      seoTitle: "T",
      seoDescription: "D",
      category: "Markets",
      tags: [],
      checks: [],
      ...extra,
    },
  });

describe.skipIf(!hasDb)("dashboard data (PostgreSQL)", () => {
  it("lists recent drafts nobody opened, newest run first", async () => {
    const recent = await makeRun([draft("a", "Opened"), draft("b", "Not opened")]);
    await article(recent, "a");
    const old = await makeRun([draft("c", "Too old")], new Date(Date.now() - 3 * 24 * 3_600_000));
    const empty = await makeRun([]);

    const mine = (await store.listUnreviewedDrafts()).filter((d) =>
      [recent, old, empty].includes(d.runId),
    );
    expect(mine).toEqual([
      expect.objectContaining({
        runId: recent,
        candidateId: "b",
        headline: "Not opened",
        category: "Markets",
      }),
    ]);
  });

  it("counts articles in editing, to send, and sent today", async () => {
    const before = await store.articleCounts();
    const runId = await makeRun([]);
    await article(runId, randomUUID());
    await article(runId, randomUUID(), { status: "ready" });
    await article(runId, randomUUID(), {
      status: "ready",
      wpPostId: 1,
      wpSentAt: new Date(),
      events: { create: { kind: "sent", version: 1 } },
    });
    expect(await store.articleCounts()).toEqual({
      editing: before.editing + 1,
      toSend: before.toSend + 1,
      sentToday: before.sentToday + 1,
    });
  });
});
