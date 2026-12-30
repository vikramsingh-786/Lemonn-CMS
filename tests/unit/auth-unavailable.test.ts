// A signed-in page while the database is down goes to /unavailable instead of crashing.
import { expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("react", async (orig) => ({
  ...(await orig<typeof import("react")>()),
  cache: (f: unknown) => f,
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => ({ value: "a-session-token" }) }),
  headers: async () => new Headers(),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
}));
let fail: Error;
vi.mock("@/lib/db", () => ({
  db: () => ({
    session: {
      findUnique: async () => {
        throw fail;
      },
    },
  }),
}));
const { getCurrentUser } = await import("@/lib/auth");

it("sends a signed-in editor to /unavailable when Neon's quota is used up, and rethrows bugs", async () => {
  fail = new Error("Your account or project has exceeded the quota. Upgrade your plan.");
  await expect(getCurrentUser()).rejects.toThrow("REDIRECT /unavailable");
  fail = new Error("a real bug");
  await expect(getCurrentUser()).rejects.toThrow("a real bug");
});
