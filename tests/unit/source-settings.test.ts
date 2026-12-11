// Admin-chosen default sources, against the QA database (TEST_DATABASE_URL, see tests/setup); skipped without one.
import { afterAll, describe, expect, it } from "vitest";

import { hasDb } from "./qa-db";

const { configuredOfficialSources, configuredSources, setSourceDefault } =
  await import("@/features/research/source-settings");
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
    // Eight news sites and four official sources, all on; every news site has a free sitemap.
    const news = await configuredSources();
    expect(news.map((s) => s.id)).toEqual([
      "moneycontrol",
      "et-markets",
      "bs-markets",
      "cnbctv18",
      "mint-markets",
      "fe-markets",
      "business-today",
      "bloomberg-markets",
    ]);
    expect(news.every((s) => s.enabled && !s.paidSearch)).toBe(true);
    const official = await configuredOfficialSources();
    expect(official.map((s) => s.name)).toEqual(["SEBI", "RBI", "NSE", "BSE"]);
    expect(official.every((s) => s.enabled)).toBe(true);

    expect(await setSourceDefault("mint-markets", false)).toBe(true);
    expect(await setSourceDefault("official-bse", false)).toBe(true);
    expect(await setSourceDefault("reuters-markets", true)).toBe(false); // removed
    expect(await setSourceDefault("not-a-source", true)).toBe(false);
    const chosen = new Map(
      [...(await configuredSources()), ...(await configuredOfficialSources())].map((s) => [
        s.id,
        s.enabled,
      ]),
    );
    expect(chosen.get("mint-markets")).toBe(false);
    expect(chosen.get("official-bse")).toBe(false);
    expect(chosen.get("official-nse")).toBe(true);
  });
});
