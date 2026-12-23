// The autopilot's start, account and Telegram list, against the QA database.
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { hasDb } from "./qa-db";

const { autopilotSince, AUTOPILOT_EMAIL } = await import("@/features/articles/autopilot-settings");
const { autopilotUserId } = await import("@/features/articles/autopilot");
const { db } = await import("@/lib/db");

const email = `autopilot-admin-${randomUUID()}@x.test`;
afterAll(async () => {
  if (!hasDb) return;
  await db().$executeRaw`DELETE FROM "AppSetting" WHERE "key" = 'autopilot'`;
  await db().user.deleteMany({ where: { email: { in: [email, AUTOPILOT_EMAIL] } } });
});

describe.skipIf(!hasDb)("autopilot start and account (PostgreSQL)", () => {
  it("starts the first time it runs, and keeps that time", async () => {
    await db().$executeRaw`DELETE FROM "AppSetting" WHERE "key" = 'autopilot'`;
    const first = await autopilotSince();
    expect(Date.now() - Date.parse(first)).toBeLessThan(60_000);
    await new Promise((r) => setTimeout(r, 20));
    expect(await autopilotSince()).toBe(first);
    await db().$executeRaw`DELETE FROM "AppSetting" WHERE "key" = 'autopilot'`;
  });

  it("keeps the latest Telegram list, and older ones for their buttons", async () => {
    const { getTelegramList, setTelegramList, findTelegramList } =
      await import("@/features/articles/autopilot-settings");
    await db().$executeRaw`DELETE FROM "AppSetting" WHERE "key" = 'telegram-list'`;
    expect(await getTelegramList()).toBeNull();
    await db().$executeRaw`DELETE FROM "AppSetting" WHERE "key" = 'telegram-lists'`;
    const list = {
      runId: "morning-run",
      candidateIds: ["c1", "c2"],
      headlines: ["A", "B"],
      sentAt: "2026-12-22T03:00:00Z",
    };
    await setTelegramList(list);
    expect(await getTelegramList()).toEqual(list);
    // A newer run's list: the older one's buttons still find it.
    await setTelegramList({ ...list, runId: "evening-run", sentAt: "2026-12-22T13:00:00Z" });
    expect((await getTelegramList())!.runId).toBe("evening-run");
    expect(await findTelegramList("morning-")).toEqual(list);
    expect(await findTelegramList("gone0000")).toBeNull();
    await db()
      .$executeRaw`DELETE FROM "AppSetting" WHERE "key" IN ('telegram-list', 'telegram-lists')`;
  });

  it("makes a test run its articles open from, which isn't the previous run for freshness", async () => {
    const { createTestRun } = await import("@/features/research/test-run");
    const { newRun, freshStart } = await import("@/features/research/discovery");
    const { createRun, getRun } = await import("@/features/research/run-store");
    const { articleForDraft, getArticleContext } = await import("@/features/articles/store");
    const admin = await db().user.create({
      data: { email: `tr-${email}`, name: "Asha", passwordHash: "x", role: "admin" },
    });
    // A real run that finished a while ago, then the test run.
    const real = newRun([], { start: "", end: "" }, "Scheduled");
    real.stage = "completed";
    await createRun(real);
    const realAt = new Date(Date.now() - 3 * 3_600_000);
    await db()
      .$executeRaw`UPDATE "ResearchRun" SET "createdAt" = ${realAt} WHERE "id" = ${real.runId}::uuid`;
    const testId = await createTestRun("Asha (test run)", admin.id);
    const test = (await getRun(testId))!;
    expect(test).toMatchObject({ test: true, stage: "completed" });

    const article = await articleForDraft(testId, test.drafts[0]!.candidateId, admin.id);
    expect(article?.headline).toMatch(/^\[TEST\] /);
    expect(await getArticleContext(article!)).not.toBeNull();

    const next = newRun([], {
      start: new Date(Date.now() - 24 * 3_600_000).toISOString(),
      end: new Date().toISOString(),
    });
    next.startedAt = new Date().toISOString();
    // Exactly an hour before the real run: the schedule fallback (the bug where the filter
    // dropped every run without a "test" key) gives another time.
    expect(await freshStart(next)).toBe(new Date(realAt.getTime() - 60 * 60_000).toISOString());

    await db().researchRun.deleteMany({ where: { id: { in: [real.runId, testId] } } });
    await db().user.delete({ where: { id: admin.id } });
  });

  it("acts as one deactivated account", async () => {
    const id = await autopilotUserId();
    expect(await autopilotUserId()).toBe(id);
    const user = await db().user.findUniqueOrThrow({ where: { id } });
    expect(user).toMatchObject({ name: "Autopilot", email: AUTOPILOT_EMAIL });
    expect(user.deactivatedAt).not.toBeNull();
  });
});
