// Adds an account from the command line: the first admin of a new deployment (there is no self
// sign-up; after this, admins add people on /admin/users). Uses DATABASE_URL (from .env too).
//
//   node scripts/add-user.mjs you@lemonn.co.in "Your Name" admin
//
// Asks for the password (at least 10 characters). Roles: admin, team, user (read-only).
import { randomBytes, scryptSync } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { PrismaPg } from "@prisma/adapter-pg";

try {
  process.loadEnvFile();
} catch {}

const [email, name, role = "admin"] = process.argv.slice(2);
if (!email?.includes("@") || !name || !["admin", "team", "user"].includes(role)) {
  console.error('Usage: node scripts/add-user.mjs <email> "<name>" [admin|team|user]');
  process.exit(1);
}
if (!process.env.DATABASE_URL) {
  console.error("Set DATABASE_URL (or put it in .env).");
  process.exit(1);
}

const rl = createInterface({ input: process.stdin, output: process.stdout });
const password = await rl.question("Password (at least 10 characters): ");
rl.close();
if (password.length < 10) {
  console.error("Use at least 10 characters.");
  process.exit(1);
}

// The app's password format (src/lib/password.ts): scrypt N=2^15, r=8, p=1, 16-byte salt.
const salt = randomBytes(16);
const key = scryptSync(password, salt, 64, { N: 32_768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
const hash = ["scrypt", 32_768, 8, 1, salt.toString("base64url"), key.toString("base64url")].join(
  "$",
);

const text = { scalarType: "string", arity: "scalar" };
const db = await new PrismaPg(process.env.DATABASE_URL).connect();
try {
  const added = await db.executeRaw({
    sql: `INSERT INTO "User" (id, email, name, role, "passwordHash", "updatedAt")
          VALUES (gen_random_uuid(), $1, $2, $3, $4, now()) ON CONFLICT (email) DO NOTHING`,
    args: [email.trim().toLowerCase(), name.trim(), role, hash],
    argTypes: [text, text, text, text],
  });
  console.log(added ? `Added ${email} (${role}).` : `${email} already has an account.`);
} finally {
  await db.dispose();
}
