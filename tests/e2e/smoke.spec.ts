// Smoke tests in a real browser: signing in and out, the main pages loading, and a new (read-only)
// account kept out of what it may not do. They create one account per run in the QA database.
import { expect, test, type Page } from "@playwright/test";

const email = `e2e-${Date.now()}@example.com`;
const password = "Correct-Horse-Battery-9";

test.describe.configure({ mode: "serial" });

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

test("a new account signs up, lands on the dashboard and is read-only", async ({ page }) => {
  await page.goto("/signup");
  await page.getByLabel("Name").fill("E2E Tester");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Create account" }).click();

  await expect(page.getByRole("heading", { name: "News Research Dashboard" })).toBeVisible();
  await expect(
    page.getByText(/Read-only access\. Team members and admins run research/),
  ).toBeVisible();

  await page.goto("/articles");
  await expect(page.getByRole("heading", { name: "Articles", exact: true })).toBeVisible();

  await page.goto("/runs");
  await expect(page.getByText(/Read-only access\. Team members and admins manage/)).toBeVisible();

  await page.goto("/admin/users");
  await expect(page.getByText("Only admins can see and manage accounts.")).toBeVisible();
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
