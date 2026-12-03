// Import first in every DB-backed test file. tests/setup/env.ts has already pointed DATABASE_URL at
// the QA database (or unset it); this checks the live connection really is a "_qa" database
// before the file's first query, so a test can never write to the dev or production database.
import { db } from "@/lib/db";

export const hasDb = Boolean(process.env.DATABASE_URL);

if (hasDb) {
  const [row] = await db().$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
  if (!row?.name.endsWith("_qa"))
    throw new Error(`Connected to "${row?.name}", not a "_qa" database: refusing to run.`);
}
