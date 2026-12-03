import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end smoke tests (tests/e2e) in a real browser against the app. The app under test writes
 * accounts to its database, so it only ever runs on the QA database (TEST_DATABASE_URL, a name
 * ending in "_qa"), never DATABASE_URL. Locally it starts `next dev`; in CI it starts the production
 * build (`next start`) that the build step made.
 */
try {
  process.loadEnvFile();
} catch {}

const qa = process.env.TEST_DATABASE_URL;
const qaName = (() => {
  try {
    return qa ? decodeURIComponent(new URL(qa).pathname.slice(1)) : "";
  } catch {
    return "";
  }
})();
if (!qa || !qaName.endsWith("_qa"))
  throw new Error(
    'E2E tests need TEST_DATABASE_URL naming a database ending in "_qa": the app under test writes to it.',
  );

const PORT = 3100;
const HOST = "127.0.0.1";

export default defineConfig({
  testDir: "tests/e2e",
  // One browser at a time: the tests share one app and one database.
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  use: { baseURL: `http://${HOST}:${PORT}`, trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `node_modules/.bin/next ${process.env.CI ? "start" : "dev"} -H ${HOST} --port ${PORT}`,
    url: `http://${HOST}:${PORT}/login`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: {
      DATABASE_URL: qa,
      // Any email may sign up in tests; runs are driven by the page (no tick).
      SIGNUP_ALLOWED_DOMAINS: "",
      RESEARCH_DRIVER: "browser",
    },
  },
});
