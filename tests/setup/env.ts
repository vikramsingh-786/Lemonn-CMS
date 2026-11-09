// Runs in every test worker before any test file. Tests only ever see the QA database:
// DATABASE_URL from .env (the dev database) is dropped and replaced by TEST_DATABASE_URL, which
// must name a database ending in "_qa". Without it, DATABASE_URL is unset and DB tests are skipped.
try {
  process.loadEnvFile();
} catch {}

delete process.env.DATABASE_URL;
const qa = process.env.TEST_DATABASE_URL;
if (qa) {
  const name = qaDatabaseName(qa);
  if (!name.endsWith("_qa"))
    throw new Error(`TEST_DATABASE_URL must name a database ending in "_qa" (it names "${name}").`);
  process.env.DATABASE_URL = qa;
}

function qaDatabaseName(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname.slice(1));
  } catch {
    throw new Error("TEST_DATABASE_URL is not a valid URL.");
  }
}
