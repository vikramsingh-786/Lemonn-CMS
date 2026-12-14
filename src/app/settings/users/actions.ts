"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { endOtherSessions, getCurrentUser } from "@/lib/auth";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { hashPassword } from "@/lib/password";
import { PASSWORD_MIN } from "@/lib/password-rules";
import { ROLES, can, toRole } from "@/lib/roles";

export type RoleChangeResult = { error: string | null };

/** Advisory lock id that serialises role changes. */
const ROLE_LOCK = 0x526f6c65; // "Role"

const schema = z.object({ userId: z.uuid(), role: z.enum(ROLES) });

type Tx = Prisma.TransactionClient;

/** Re-read inside the transaction, so a demoted or deactivated admin can't act. */
async function isActiveAdmin(tx: Tx, userId: string): Promise<boolean> {
  const u = await tx.user.findUnique({
    where: { id: userId },
    select: { role: true, deactivatedAt: true },
  });
  return !!u && !u.deactivatedAt && can(toRole(u.role), "users:manage");
}

/** Admins who can still sign in. There must always be at least one. */
const activeAdmins = (tx: Tx) => tx.user.count({ where: { role: "admin", deactivatedAt: null } });

/**
 * Sets another account's role. Admins only; an admin can't change their own role, so the one
 * making changes always stays admin (there is never zero admins). Applies on the account's next
 * request: roles are read from the database on every request.
 */
export async function setRole(userId: string, role: string): Promise<RoleChangeResult> {
  const me = await getCurrentUser();
  if (!me) return { error: "Your session has ended. Sign in again." };
  if (!can(me.role, "users:manage")) return { error: "Only admins can change roles." };
  const parsed = schema.safeParse({ userId, role });
  if (!parsed.success) return { error: "Unknown account or role." };
  if (parsed.data.userId === me.id)
    return { error: "You can't change your own role. Ask another admin." };
  // Serialised, and the caller's role re-read inside: two admins demoting each other at the same
  // moment can't both succeed, so there is always an admin.
  const error = await db().$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${ROLE_LOCK})`;
    if (!(await isActiveAdmin(tx, me.id))) return "Only admins can change roles.";
    const target = await tx.user.findUnique({
      where: { id: parsed.data.userId },
      select: { role: true, deactivatedAt: true },
    });
    if (!target) return "That account no longer exists.";
    if (target.role === "admin" && !target.deactivatedAt && parsed.data.role !== "admin") {
      if ((await activeAdmins(tx)) <= 1) return "This is the last admin account.";
    }
    await tx.user.update({ where: { id: parsed.data.userId }, data: { role: parsed.data.role } });
    return null;
  });
  if (error) return { error };
  revalidatePath("/settings/users");
  return { error: null };
}

const passwordSchema = z.object({
  userId: z.uuid(),
  password: z.string().min(PASSWORD_MIN, `Use at least ${PASSWORD_MIN} characters.`).max(200),
});

/**
 * Sets another account's password (for someone locked out; the app can't send email) and signs
 * them out everywhere. Admins only; their own password is changed on /account.
 */
export async function setPassword(userId: string, password: string): Promise<RoleChangeResult> {
  const me = await getCurrentUser();
  if (!me) return { error: "Your session has ended. Sign in again." };
  if (!can(me.role, "users:manage")) return { error: "Only admins can set passwords." };
  const parsed = passwordSchema.safeParse({ userId, password });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the password." };
  if (parsed.data.userId === me.id)
    return { error: "Change your own password on your Account page." };
  const passwordHash = await hashPassword(parsed.data.password);
  const { count } = await db().user.updateMany({
    where: { id: parsed.data.userId },
    data: { passwordHash },
  });
  if (!count) return { error: "That account no longer exists." };
  await endOtherSessions(parsed.data.userId, null);
  return { error: null };
}

const activeSchema = z.object({ userId: z.uuid(), active: z.boolean() });

/**
 * Deactivates an account (someone left: no sign-in, every session ended at once) or reactivates
 * it. Their runs and articles keep their name. Admins only; never their own account, and never
 * the last active admin. Serialised with role changes, so the last admin can't be lost in a race.
 */
export async function setActive(userId: string, active: boolean): Promise<RoleChangeResult> {
  const me = await getCurrentUser();
  if (!me) return { error: "Your session has ended. Sign in again." };
  if (!can(me.role, "users:manage")) return { error: "Only admins can deactivate accounts." };
  const parsed = activeSchema.safeParse({ userId, active });
  if (!parsed.success) return { error: "Unknown account." };
  if (parsed.data.userId === me.id) return { error: "You can't deactivate your own account." };
  const error = await db().$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${ROLE_LOCK})`;
    if (!(await isActiveAdmin(tx, me.id))) return "Only admins can deactivate accounts.";
    const target = await tx.user.findUnique({
      where: { id: parsed.data.userId },
      select: { role: true, deactivatedAt: true },
    });
    if (!target) return "That account no longer exists.";
    if (parsed.data.active) {
      if (target.deactivatedAt)
        await tx.user.update({ where: { id: parsed.data.userId }, data: { deactivatedAt: null } });
      return null;
    }
    if (target.deactivatedAt) return null; // already deactivated
    if (target.role === "admin" && (await activeAdmins(tx)) <= 1)
      return "This is the last admin account.";
    await tx.user.update({
      where: { id: parsed.data.userId },
      data: { deactivatedAt: new Date() },
    });
    await tx.session.deleteMany({ where: { userId: parsed.data.userId } });
    return null;
  });
  if (error) return { error };
  revalidatePath("/settings/users");
  return { error: null };
}

const newUserSchema = z.object({
  name: z.string().trim().min(1, "Enter their name.").max(80, "Use at most 80 characters."),
  email: z.string().trim().toLowerCase().email("Enter a valid email address.").max(200),
  role: z.enum(ROLES, "Pick a role."),
  password: z
    .string()
    .min(PASSWORD_MIN, `Use at least ${PASSWORD_MIN} characters.`)
    .max(200, "Use at most 200 characters."),
});

/**
 * Adds an account (there is no self sign-up: only admins add people). The admin tells them the
 * email and temporary password; they change it on their Account page.
 */
export async function createUser(input: {
  name: string;
  email: string;
  role: string;
  password: string;
}): Promise<RoleChangeResult> {
  const me = await getCurrentUser();
  if (!me) return { error: "Your session has ended. Sign in again." };
  if (!can(me.role, "users:manage")) return { error: "Only admins can add accounts." };
  const parsed = newUserSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form." };
  const { name, email, role, password } = parsed.data;
  if (password.toLowerCase().includes(email.split("@")[0]!.toLowerCase()))
    return { error: "Don't use their email name in the password." };
  if (await db().user.findUnique({ where: { email }, select: { id: true } }))
    return { error: "An account with this email already exists." };
  try {
    await db().user.create({
      data: { name, email, role, passwordHash: await hashPassword(password) },
    });
  } catch (e) {
    if ((e as { code?: string }).code === "P2002")
      return { error: "An account with this email already exists." };
    throw e;
  }
  revalidatePath("/settings/users");
  return { error: null };
}
