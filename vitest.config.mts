import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "server-only": fileURLToPath(new URL("./tests/server-only-stub.ts", import.meta.url)),
    },
  },
  test: {
    environment: "node",
    include: ["tests/unit/**/*.test.{ts,tsx}"],
    // Tests see only the QA database (TEST_DATABASE_URL, name ending in "_qa"), never DATABASE_URL.
    globalSetup: ["tests/setup/migrate-qa.ts"],
    setupFiles: ["tests/setup/env.ts"],
  },
});
