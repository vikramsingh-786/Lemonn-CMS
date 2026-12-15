// Accounts, sessions, roles and attempt limits. DB parts run against the QA database
// (TEST_DATABASE_URL, see tests/setup) and are skipped without one. next/headers is replaced by a cookie jar.
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const jar = new Map<string, string>();
let ip = "203.0.113.7";
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    has: (name: string) => jar.has(name),
    set: (name: string, value: string) => void jar.set(name, value),
    delete: (name: string) => void jar.delete(name),
  }),
  headers: async () => new Headers({ "x-forwarded-for": `${ip}, 10.0.0.1` }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
}));

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { hasDb } from "./qa-db";

const { hashPassword, verifyPassword, DUMMY_HASH } = await import("@/lib/password");
const { can, toRole } = await import("@/lib/roles");
const auth = await import("@/lib/auth");
const { login } = await import("@/app/login/actions");
const { changePassword } = await import("@/app/account/actions");
const { setRole, setPassword, setActive, createUser } =
  await import("@/app/settings/users/actions");
const { db } = await import("@/lib/db");
const { SESSION_COOKIE } = await import("@/lib/session-cookie");

const emails: string[] = [];
const newEmail = () => {
  const e = `test-${randomUUID()}@example.test`;
  emails.push(e);
  return e;
};
const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};
const redirectOf = async (p: Promise<unknown>) => {
  try {
    return { result: await p };
  } catch (e) {
    return { redirect: (e as Error).message.replace("REDIRECT ", "") };
  }
};

/** An account as an admin adds it (there is no self sign-up), signed in on this device (the jar). */
async function signUp(name: string, email: string, password: string) {
  const user = await db().user.create({
    data: { name, email, passwordHash: await hashPassword(password) },
  });
  await auth.createSession(user.id);
  return user;
}

beforeEach(() => {
  jar.clear();
  ip = `203.0.113.${Math.floor(Math.random() * 250)}`;
});

afterAll(async () => {
  if (!hasDb) return;
  await db().user.deleteMany({ where: { email: { in: emails } } }); // cascades to sessions
  await db().loginAttempt.deleteMany({ where: { key: { in: emails.map((e) => `email:${e}`) } } });
});

describe("passwords", () => {
  it("hashes with scrypt and a salt, never storing the password, and verifies in constant time", async () => {
    const hash = await hashPassword("correct horse battery");
    expect(hash).toMatch(/^scrypt\$32768\$8\$1\$/);
    expect(hash).not.toContain("correct horse");
    expect(await hashPassword("correct horse battery")).not.toBe(hash); // salted
    expect(await verifyPassword("correct horse battery", hash)).toBe(true);
    expect(await verifyPassword("correct horse batterY", hash)).toBe(false);
    expect(await verifyPassword("x", "not-a-hash")).toBe(false);
    expect(await verifyPassword("anything", DUMMY_HASH)).toBe(false);
  });
});

describe("roles", () => {
  it("grants admin everything, team research + editing, user nothing", () => {
    expect(can("admin", "users:manage")).toBe(true);
    expect(can("team", "research:run") && can("team", "articles:edit")).toBe(true);
    expect(can("team", "users:manage")).toBe(false);
    expect(can("user", "research:run") || can("user", "articles:edit")).toBe(false);
    expect(toRole("ADMIN ")).toBe("user"); // unknown or mistyped values are read-only
  });
});

describe.skipIf(!hasDb)("accounts and sessions (PostgreSQL)", () => {
  it("an added account is read-only by default, and sign-out ends the session for real", async () => {
    const email = newEmail();
    await signUp("Asha Rao", email, "a long passphrase here");
    expect(await auth.getCurrentUser()).toMatchObject({ email, name: "Asha Rao", role: "user" });

    const token = jar.get(SESSION_COOKIE)!;
    await auth.endSession();
    expect(await auth.getCurrentUser()).toBeNull();
    jar.set(SESSION_COOKIE, token); // a copied cookie after sign-out
    expect(await auth.getCurrentUser()).toBeNull();
  });

  it("applies a role change in the database on the very next request", async () => {
    const email = newEmail();
    await redirectOf(signUp("Dev", email, "another long passphrase"));
    expect((await auth.getCurrentUser())?.role).toBe("user");
    await db().user.update({ where: { email }, data: { role: "team" } });
    expect((await auth.getCurrentUser())?.role).toBe("team");
  });

  it("lets only admins change roles, never their own, and only to a known role", async () => {
    const other = newEmail();
    await redirectOf(signUp("Other", other, "other long passphrase"));
    const otherId = (await auth.getCurrentUser())!.id;
    jar.clear();
    const email = newEmail();
    await redirectOf(signUp("Boss", email, "boss long passphrase"));
    const me = (await auth.getCurrentUser())!;

    expect((await setRole(otherId, "team")).error).toContain("Only admins");
    await db().user.update({ where: { id: me.id }, data: { role: "admin" } });
    expect(await setRole(otherId, "team")).toEqual({ error: null });
    expect((await db().user.findUnique({ where: { id: otherId } }))?.role).toBe("team");
    expect((await setRole(otherId, "owner")).error).toContain("Unknown");
    expect((await setRole(me.id, "user")).error).toContain("your own role");
    expect((await db().user.findUnique({ where: { id: me.id } }))?.role).toBe("admin");
    expect((await setRole(randomUUID(), "team")).error).toContain("no longer exists");
    jar.clear();
    expect((await setRole(otherId, "admin")).error).toContain("session has ended");
  });

  it("answers 401 without a session and 403 when the role lacks the permission", async () => {
    expect((await auth.requireApi()).denied?.status).toBe(401);
    const email = newEmail();
    await redirectOf(signUp("Reader", email, "reader passphrase 123"));
    const denied = (await auth.requireApi("research:run")).denied!;
    expect(denied.status).toBe(403);
    expect((await denied.json()).error.message).toContain("Read-only");
    expect((await auth.requireApi()).user?.email).toBe(email);
  });

  it("ends expired sessions", async () => {
    const email = newEmail();
    await redirectOf(signUp("Old", email, "expiring passphrase"));
    const user = await db().user.findUniqueOrThrow({ where: { email } });
    await db().session.updateMany({
      where: { userId: user.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect(await auth.getCurrentUser()).toBeNull();
    expect(await db().session.count({ where: { userId: user.id } })).toBe(0);
  });

  it("rejects wrong passwords and unknown emails alike, then limits attempts per email", async () => {
    const email = newEmail();
    await redirectOf(signUp("Target", email, "target passphrase 1"));
    jar.clear();
    expect((await login({ error: null }, form({ email: newEmail(), password: "x" }))).error).toBe(
      "Wrong email or password.",
    );
    for (let i = 0; i < 5; i++) {
      ip = `198.51.100.${i}`; // a different network each time: the email limit still applies
      expect((await login({ error: null }, form({ email, password: `guess ${i}` }))).error).toBe(
        "Wrong email or password.",
      );
    }
    ip = "198.51.100.99";
    expect(
      (await login({ error: null }, form({ email, password: "target passphrase 1" }))).error,
    ).toMatch(/Too many failed attempts/);
  });

  it("signs in with the right password and returns to the requested page", async () => {
    const email = newEmail();
    await redirectOf(signUp("Back", email, "come back passphrase"));
    jar.clear();
    const res = await redirectOf(
      login(
        { error: null },
        form({ email: email.toUpperCase(), password: "come back passphrase", next: "/articles/x" }),
      ),
    );
    expect(res.redirect).toBe("/articles/x");
    expect((await auth.getCurrentUser())?.email).toBe(email);
    const evil = await redirectOf(
      login(
        { error: null },
        form({ email, password: "come back passphrase", next: "//evil.example" }),
      ),
    );
    expect(evil.redirect).toBe("/");
  });

  it("changing the password signs out the account's other devices but keeps this one", async () => {
    const email = newEmail();
    await redirectOf(signUp("Two Devices", email, "first passphrase 1"));
    const laptop = jar.get(SESSION_COOKIE)!;
    jar.clear();
    await redirectOf(login({ error: null }, form({ email, password: "first passphrase 1" })));
    const phone = jar.get(SESSION_COOKIE)!;
    expect(
      (
        await changePassword(
          { error: null, done: null },
          form({ current: "wrong", next: "second passphrase 2" }),
        )
      ).error,
    ).toMatch(/current password/);
    const done = await changePassword(
      { error: null, done: null },
      form({ current: "first passphrase 1", next: "second passphrase 2" }),
    );
    expect(done.done).toContain("Signed out 1 other device");
    expect(await auth.getCurrentUser()).not.toBeNull(); // the phone (this browser) stays in
    jar.set(SESSION_COOKIE, laptop);
    expect(await auth.getCurrentUser()).toBeNull(); // the laptop is out
    jar.set(SESSION_COOKIE, phone);
    jar.clear();
    expect(
      (await login({ error: null }, form({ email, password: "first passphrase 1" }))).error,
    ).toBe("Wrong email or password.");
  });

  it("lets an admin set another account's password, signing that account out everywhere", async () => {
    const email = newEmail();
    await redirectOf(signUp("Locked", email, "forgotten passphrase"));
    const userId = (await auth.getCurrentUser())!.id;
    jar.clear();
    await redirectOf(signUp("Admin", newEmail(), "admin long passphrase"));
    const me = (await auth.getCurrentUser())!;

    expect((await setPassword(userId, "a brand new passphrase")).error).toContain("Only admins");
    await db().user.update({ where: { id: me.id }, data: { role: "admin" } });
    expect((await setPassword(me.id, "a brand new passphrase")).error).toContain("Account page");
    expect((await setPassword(userId, "short")).error).toContain("at least 10");
    expect((await setPassword(randomUUID(), "a brand new passphrase")).error).toContain(
      "no longer exists",
    );
    expect(await setPassword(userId, "a brand new passphrase")).toEqual({ error: null });
    expect(await db().session.count({ where: { userId } })).toBe(0);
    const row = (await db().user.findUnique({ where: { id: userId } }))!;
    expect(await verifyPassword("a brand new passphrase", row.passwordHash)).toBe(true);
    expect(await verifyPassword("forgotten passphrase", row.passwordHash)).toBe(false);
  });

  it("deactivates an account: sessions end, sign-in is refused, history stays; then reactivates", async () => {
    const email = newEmail();
    await redirectOf(signUp("Leaver", email, "leaving passphrase 1"));
    const leaverId = (await auth.getCurrentUser())!.id;
    const leaverToken = jar.get(SESSION_COOKIE)!;
    jar.clear();
    await redirectOf(signUp("Admin", newEmail(), "admin long passphrase"));
    const me = (await auth.getCurrentUser())!;

    expect((await setActive(leaverId, false)).error).toContain("Only admins");
    await db().user.update({ where: { id: me.id }, data: { role: "admin" } });
    expect((await setActive(me.id, false)).error).toContain("your own account");
    expect((await setActive(randomUUID(), false)).error).toContain("no longer exists");

    expect(await setActive(leaverId, false)).toEqual({ error: null });
    expect(await db().session.count({ where: { userId: leaverId } })).toBe(0);
    expect((await db().user.findUnique({ where: { id: leaverId } }))?.deactivatedAt).toBeInstanceOf(
      Date,
    );
    expect(await setActive(leaverId, false)).toEqual({ error: null }); // twice is harmless

    const adminToken = jar.get(SESSION_COOKIE)!;
    jar.clear();
    jar.set(SESSION_COOKIE, leaverToken); // the leaver's old cookie
    expect(await auth.getCurrentUser()).toBeNull();
    jar.clear();
    // Right password: told why. Wrong password: the usual message, so nothing is revealed.
    expect(
      (await login({ error: null }, form({ email, password: "leaving passphrase 1" }))).error,
    ).toContain("deactivated");
    expect(
      (await login({ error: null }, form({ email, password: "a wrong passphrase" }))).error,
    ).toBe("Wrong email or password.");
    expect(jar.has(SESSION_COOKIE)).toBe(false);

    jar.set(SESSION_COOKIE, adminToken);
    expect(await setActive(leaverId, true)).toEqual({ error: null });
    jar.clear();
    const back = await redirectOf(
      login({ error: null }, form({ email, password: "leaving passphrase 1" })),
    );
    expect(back.redirect).toBe("/");
    expect((await auth.getCurrentUser())?.id).toBe(leaverId);
  });

  it("a deactivated admin loses admin powers at once", async () => {
    await redirectOf(signUp("Old admin", newEmail(), "old admin passphrase"));
    const old = (await auth.getCurrentUser())!;
    const oldToken = jar.get(SESSION_COOKIE)!;
    jar.clear();
    await redirectOf(signUp("New admin", newEmail(), "new admin passphrase"));
    const me = (await auth.getCurrentUser())!;
    await db().user.updateMany({ where: { id: { in: [old.id, me.id] } }, data: { role: "admin" } });

    expect(await setActive(old.id, false)).toEqual({ error: null });
    jar.clear();
    jar.set(SESSION_COOKIE, oldToken);
    expect((await setRole(me.id, "user")).error).toContain("session has ended");
    expect((await setActive(me.id, false)).error).toContain("session has ended");
    expect((await db().user.findUnique({ where: { id: me.id } }))?.role).toBe("admin");
  });

  it("lets only admins add accounts, refusing duplicate emails and weak passwords", async () => {
    const email = newEmail();
    const me = await signUp("Adder", email, "adder long passphrase");
    const input = {
      name: "New Person",
      email: newEmail(),
      role: "team",
      password: "a new long passphrase",
    };
    expect((await createUser(input)).error).toContain("Only admins");
    await db().user.update({ where: { id: me.id }, data: { role: "admin" } });
    expect(await createUser(input)).toEqual({ error: null });
    const added = await db().user.findUnique({ where: { email: input.email } });
    expect(added).toMatchObject({ name: "New Person", role: "team" });
    expect(added!.passwordHash).not.toContain("passphrase");
    // The new person signs in with the temporary password.
    jar.clear();
    const signedIn = await redirectOf(
      login({ error: null }, form({ email: input.email, password: input.password, next: "/" })),
    );
    expect(signedIn.redirect).toBe("/");
    expect((await auth.getCurrentUser())?.email).toBe(input.email);

    jar.clear();
    await auth.createSession(me.id);
    expect((await createUser({ ...input, name: "Twice" })).error).toMatch(/already exists/);
    expect((await createUser({ ...input, email: newEmail(), password: "short" })).error).toMatch(
      /at least 10/,
    );
    expect((await createUser({ ...input, email: newEmail(), role: "owner" })).error).toBeTruthy();
  });
});
