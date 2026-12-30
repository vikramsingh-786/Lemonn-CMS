import { describe, expect, it, vi } from "vitest";

let fail: unknown = null;
vi.mock("@/lib/db", () => ({
  db: () => ({
    $queryRaw: async () => {
      if (fail) throw fail;
      return [{ "?column?": 1 }];
    },
  }),
}));
const { isDatabaseUnavailable, databaseReachable } = await import("@/lib/db-errors");

// Shaped like the Prisma error in the 29 Dec 2026 Vercel log.
const quota = Object.assign(
  new Error(
    "Invalid `prisma.session.findUnique()` invocation:\n\nDatabase error. Code: `53000`. Message: `Your account or project has exceeded the quota. Upgrade your plan to increase limits.`",
  ),
  {
    code: "P2039",
    meta: {
      driverAdapterError: new Error(
        "Your account or project has exceeded the quota. Upgrade your plan to increase limits.",
      ),
    },
  },
);

describe("isDatabaseUnavailable", () => {
  it("knows Neon's quota error, unreachable servers and Prisma's connection codes", () => {
    expect(isDatabaseUnavailable(quota)).toBe(true);
    expect(
      isDatabaseUnavailable({
        meta: { driverAdapterError: { message: "exceeded the data transfer quota" } },
      }),
    ).toBe(true);
    expect(isDatabaseUnavailable(Object.assign(new Error("x"), { code: "P1001" }))).toBe(true);
    expect(isDatabaseUnavailable(new Error("connect ECONNREFUSED 1.2.3.4:5432"))).toBe(true);
    expect(
      isDatabaseUnavailable(
        new Error("x", { cause: new Error("Connection terminated unexpectedly") }),
      ),
    ).toBe(true);
  });

  it("leaves real bugs alone", () => {
    expect(
      isDatabaseUnavailable(
        Object.assign(new Error("Unique constraint failed"), { code: "P2002" }),
      ),
    ).toBe(false);
    expect(isDatabaseUnavailable(new TypeError("cannot read properties of undefined"))).toBe(false);
    expect(isDatabaseUnavailable(null)).toBe(false);
  });
});

describe("databaseReachable", () => {
  it("is ok when the database answers, and says why when it can't", async () => {
    fail = null;
    expect(await databaseReachable()).toEqual({ ok: true });
    fail = quota;
    expect(await databaseReachable()).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/exceeded the quota/),
    });
    fail = new TypeError("a bug");
    await expect(databaseReachable()).rejects.toThrow("a bug");
  });
});
