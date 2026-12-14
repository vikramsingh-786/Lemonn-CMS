// Smoke tests in a real browser: signing in and out, the main pages loading, and a new (read-only)
// account kept out of what it may not do. There is no self sign-up, so each run adds one account
// straight to the QA database (as an admin would) and removes it afterwards.
import { randomBytes, scryptSync } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { expect, test, type Page } from "@playwright/test";

const email = `e2e-${Date.now()}@example.com`;
const password = "Correct-Horse-Battery-9";

test.describe.configure({ mode: "serial" });

/**
 * One SQL statement on the QA database, through Prisma's Postgres driver (the generated client is
 * an ES module that Playwright's loader can't import). Returns the rows changed.
 */
async function sql(query: string, args: string[]): Promise<number> {
  const db = await new PrismaPg(process.env.TEST_DATABASE_URL!).connect();
  try {
    return await db.executeRaw({
      sql: query,
      args,
      argTypes: args.map(() => ({ scalarType: "string", arity: "scalar" }) as const),
    });
  } finally {
    await db.dispose();
  }
}

/** The app's password format (src/lib/password.ts): scrypt N=2^15, r=8, p=1, 16-byte salt. */
function hashPassword(pass: string): string {
  const salt = randomBytes(16);
  const key = scryptSync(pass, salt, 64, { N: 32_768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return ["scrypt", 32_768, 8, 1, salt.toString("base64url"), key.toString("base64url")].join("$");
}

test.beforeAll(async () => {
  // A read-only account, as an admin adds it.
  await sql(
    `INSERT INTO "User" (id, email, name, "passwordHash", "updatedAt") VALUES (gen_random_uuid(), $1, $2, $3, now())`,
    [email, "E2E Tester", hashPassword(password)],
  );
});

test.afterAll(async () => {
  // Its sessions go with it.
  await sql(`DELETE FROM "User" WHERE email = $1`, [email]);
});

async function signIn(page: Page, pass: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(pass);
  await page.getByRole("button", { name: "Sign in" }).click();
}

test("signed out, a page sends you to sign in and back", async ({ page }) => {
  await page.goto("/articles");
  await expect(page).toHaveURL(/\/login\?next=%2Farticles$/);
  await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
});

test("there is no sign-up page; an added account signs in read-only", async ({ page }) => {
  await page.goto("/login");
  await expect(
    page.getByText(/No account yet, or forgot your password\? Ask an admin/),
  ).toBeVisible();
  // The old address is gone: signed out, it only leads back to sign-in.
  await page.goto("/signup");
  await expect(page).toHaveURL(/\/login/);

  await signIn(page, password);
  await expect(page.getByRole("heading", { name: "News Research Dashboard" })).toBeVisible();
  await expect(
    page.getByText(/Read-only access\. Team members and admins run research/),
  ).toBeVisible();

  await page.goto("/articles");
  await expect(page.getByRole("heading", { name: "Articles", exact: true })).toBeVisible();

  await page.goto("/runs");
  await expect(page.getByText(/Read-only access\. Team members and admins manage/)).toBeVisible();

  await page.goto("/settings/users");
  await expect(page.getByText("Only admins can see and manage accounts.")).toBeVisible();

  // An address that doesn't exist: a 404 page with the way back.
  const missing = await page.goto("/no-such-page");
  expect(missing?.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await page.getByRole("link", { name: "Dashboard" }).click();
  await expect(page.getByRole("heading", { name: "News Research Dashboard" })).toBeVisible();
});

test("signs in with the right password only, and signs out", async ({ page }) => {
  await signIn(page, `${password}x`);
  await expect(page.getByText("Wrong email or password.")).toBeVisible();

  await signIn(page, password);
  await expect(page.getByRole("heading", { name: "News Research Dashboard" })).toBeVisible();

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login/);
  await page.goto("/");
  await expect(page).toHaveURL(/\/login/);
});
