// The autopilot's switch and account, against the QA database.
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { hasDb } from "./qa-db";

const { getAutopilot, setAutopilot, AUTOPILOT_EMAIL } =
  await import("@/features/articles/autopilot-settings");
const { autopilotUserId } = await import("@/features/articles/autopilot");
const { db } = await import("@/lib/db");

const email = `autopilot-admin-${randomUUID()}@x.test`;
afterAll(async () => {
  if (!hasDb) return;
  await db().$executeRaw`DELETE FROM "AppSetting" WHERE "key" = 'autopilot'`;
  await db().user.deleteMany({ where: { email: { in: [email, AUTOPILOT_EMAIL] } } });
});

describe.skipIf(!hasDb)("autopilot switch and account (PostgreSQL)", () => {
  it("is off until switched on, and records who switched it", async () => {
    await db().$executeRaw`DELETE FROM "AppSetting" WHERE "key" = 'autopilot'`;
    expect(await getAutopilot()).toEqual({
      enabled: false,
      mode: "all",
      updatedAt: null,
      updatedBy: null,
    });
    const admin = await db().user.create({
      data: { email, name: "Asha", passwordHash: "x", role: "admin" },
    });
    await setAutopilot(true, admin.id);
    const on = await getAutopilot();
    expect(on).toMatchObject({ enabled: true, updatedBy: "Asha" });
    expect(Date.now() - Date.parse(on.updatedAt!)).toBeLessThan(60_000);
    await setAutopilot(true, admin.id, "telegram");
    expect(await getAutopilot()).toMatchObject({ enabled: true, mode: "telegram" });
    await setAutopilot(false, admin.id);
    expect((await getAutopilot()).enabled).toBe(false);
  });

  it("turns itself on in Telegram mode once Telegram is set up, but never over an admin's choice", async () => {
    const { ensureTelegramDefault } = await import("@/features/articles/autopilot-settings");
    await db().$executeRaw`DELETE FROM "AppSetting" WHERE "key" = 'autopilot'`;
    const never = await getAutopilot();
    expect(await ensureTelegramDefault(never, false)).toEqual(never); // no Telegram: stays off
    const on = await ensureTelegramDefault(never, true);
    expect(on).toMatchObject({ enabled: true, mode: "telegram", updatedBy: null });
    expect(on.updatedAt).not.toBeNull();
    // An admin turned it off: the default doesn't turn it back on.
    const admin = await db().user.create({
      data: { email: `off-${email}`, name: "Asha", passwordHash: "x", role: "admin" },
    });
    await setAutopilot(false, admin.id);
    const off = await getAutopilot();
    expect(await ensureTelegramDefault(off, true)).toMatchObject({ enabled: false });
    expect((await getAutopilot()).enabled).toBe(false);
    await db().user.delete({ where: { id: admin.id } });
    await db().$executeRaw`DELETE FROM "AppSetting" WHERE "key" = 'autopilot'`;
  });

  it("keeps the Telegram list the replies' numbers point into", async () => {
    const { getTelegramList, setTelegramList } =
      await import("@/features/articles/autopilot-settings");
    await db().$executeRaw`DELETE FROM "AppSetting" WHERE "key" = 'telegram-list'`;
    expect(await getTelegramList()).toBeNull();
    const list = { runId: "r1", candidateIds: ["c1", "c2"], headlines: ["A", "B"], sentAt: "x" };
    await setTelegramList(list);
    expect(await getTelegramList()).toEqual(list);
    await db().$executeRaw`DELETE FROM "AppSetting" WHERE "key" = 'telegram-list'`;
  });

  it("acts as one deactivated account", async () => {
    const id = await autopilotUserId();
    expect(await autopilotUserId()).toBe(id);
    const user = await db().user.findUniqueOrThrow({ where: { id } });
    expect(user).toMatchObject({ name: "Autopilot", email: AUTOPILOT_EMAIL });
    expect(user.deactivatedAt).not.toBeNull();
  });
});
