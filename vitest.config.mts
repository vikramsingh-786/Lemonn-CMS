import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * Files that use the QA database. They share one database and some assert run-wide rules (one
 * active run at a time), so they run one file at a time; the other files run in parallel.
 */
const DB_TESTS = [
  "tests/unit/article-store.test.ts",
  "tests/unit/auth.test.ts",
  "tests/unit/autopilot-db.test.ts",
  "tests/unit/background.test.ts",
  "tests/unit/companies.test.ts",
  "tests/unit/dashboard-counts.test.ts",
  "tests/unit/official-index.test.ts",
  "tests/unit/operations.test.ts",
  "tests/unit/retention.test.ts",
  "tests/unit/run-store.test.ts",
  "tests/unit/schedule.test.ts",
  "tests/unit/seen-stories.test.ts",
  "tests/unit/source-settings.test.ts",
  "tests/unit/worker.test.ts",
];

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "server-only": fileURLToPath(new URL("./tests/server-only-stub.ts", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    // Tests see only the QA database (TEST_DATABASE_URL, name ending in "_qa"), never DATABASE_URL.
    globalSetup: ["tests/setup/migrate-qa.ts"],
    setupFiles: ["tests/setup/env.ts"],
    projects: [
      {
        extends: true,
        test: { name: "unit", include: ["tests/unit/**/*.test.{ts,tsx}"], exclude: DB_TESTS },
      },
      {
        extends: true,
        // DB round trips (and the providers' real retry back-off, 1 s + 2 s, in the budget test)
        // exceed Vitest's 5 s default on a loaded machine.
        test: { name: "db", include: DB_TESTS, fileParallelism: false, testTimeout: 30_000 },
      },
    ],
  },
});
