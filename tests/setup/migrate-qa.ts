// Global setup: brings the QA database up to the committed migrations before DB tests run.
// Refuses any database whose name doesn't end in "_qa", checked on the live connection.
import { execFileSync } from "node:child_process";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../../src/generated/prisma/client";

export default async function setup() {
  try {
    process.loadEnvFile();
  } catch {}
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    console.warn("TEST_DATABASE_URL is not set: database tests are skipped.");
    return;
  }
  const client = new PrismaClient({ adapter: new PrismaPg(url) });
  try {
    const [row] = await client.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
    if (!row?.name.endsWith("_qa"))
      throw new Error(`Refusing to migrate "${row?.name}": test databases must end in "_qa".`);
  } finally {
    await client.$disconnect();
  }
  execFileSync("node_modules/.bin/prisma", ["migrate", "deploy"], {
    env: { ...process.env, DATABASE_URL: url },
    stdio: "pipe",
  });
}
