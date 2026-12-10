// Admin-chosen default sources, against the QA database (TEST_DATABASE_URL, see tests/setup); skipped without one.
import { afterAll, describe, expect, it } from "vitest";

import { hasDb } from "./qa-db";

const { configuredSources, setSourceDefault } = await import("@/features/research/source-settings");
const { db } = await import("@/lib/db");
const before = hasDb ? await db().sourceSetting.findMany() : [];

afterAll(async () => {
  if (!hasDb) return;
  await db().sourceSetting.deleteMany();
  if (before.length) await db().sourceSetting.createMany({ data: before });
});

describe.skipIf(!hasDb)("source defaults (PostgreSQL)", () => {
  it("uses the code default until an admin chooses, then the admin's choice", async () => {
    await db().sourceSetting.deleteMany();
    const initial = new Map((await configuredSources()).map((s) => [s.id, s]));
    expect(initial.get("mint-markets")?.enabled).toBe(true);
    // Off until an admin turns them on: Reuters (paid search, mostly global news), Bloomberg
    // (global, paywalled), and the two extra free sitemaps. Paid search = no sitemap (Reuters) or a
    // sitemap that refuses us.
    expect(
      [...initial.values()]
        .filter((s) => !s.enabled)
        .map((s) => s.id)
        .sort(),
    ).toEqual(["bloomberg-markets", "business-today", "reuters-markets", "zee-business"]);
    expect(initial.get("reuters-markets")?.paidSearch).toBe(true);
    expect(initial.get("moneycontrol")?.paidSearch).toBe(false);
    expect(initial.get("bs-markets")?.paidSearch).toBe(false);
    expect(initial.get("et-markets")?.paidSearch).toBe(false);
    expect(initial.get("bloomberg-markets")?.paidSearch).toBe(false);

    expect(await setSourceDefault("mint-markets", false)).toBe(true);
    expect(await setSourceDefault("bloomberg-markets", false)).toBe(true);
    expect(await setSourceDefault("not-a-source", true)).toBe(false);
    const chosen = new Map((await configuredSources()).map((s) => [s.id, s.enabled]));
    expect(chosen.get("mint-markets")).toBe(false);
    expect(chosen.get("bloomberg-markets")).toBe(false);
  });
});
