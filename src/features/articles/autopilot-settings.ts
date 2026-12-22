import "server-only";
import { db } from "@/lib/db";

/**
 * The autopilot (autopilot.ts, telegram.ts) has no switch since 22 Dec 2026: with the Telegram bot
 * set up it sends each run's drafts to the chats and publishes the ones tapped Publish. Kept in the
 * AppSetting table, read with SQL: since when it takes runs up, and the bot's last list.
 */
const KEY = "autopilot";
/** The account the autopilot acts as (autopilot.ts): deactivated, hidden from the users list. */
export const AUTOPILOT_EMAIL = "autopilot@lemonn-newsroom.local";

async function read(
  key: string,
): Promise<{ value: unknown; updatedAt: Date; name: string | null } | null> {
  const rows = await db().$queryRaw<{ value: unknown; updatedAt: Date; name: string | null }[]>`
    SELECT s."value", s."updatedAt", u."name"
      FROM "AppSetting" s LEFT JOIN "User" u ON u."id" = s."updatedById"
     WHERE s."key" = ${key}`;
  return rows[0] ?? null;
}

async function write(key: string, value: unknown, userId: string | null): Promise<void> {
  const json = JSON.stringify(value);
  await db().$executeRaw`
    INSERT INTO "AppSetting" ("key", "value", "updatedAt", "updatedById")
    VALUES (${key}, ${json}::jsonb, now(), ${userId}::uuid)
    ON CONFLICT ("key") DO UPDATE
      SET "value" = EXCLUDED."value", "updatedAt" = now(), "updatedById" = EXCLUDED."updatedById"`;
}

/**
 * Since when the autopilot takes up runs' drafts: the first time it ran with Telegram set up (an
 * older row, from the switch before 22 Dec 2026, keeps its time). Only the first caller writes it.
 */
export async function autopilotSince(): Promise<string> {
  await db().$executeRaw`
    INSERT INTO "AppSetting" ("key", "value", "updatedAt", "updatedById")
    VALUES (${KEY}, ${JSON.stringify({ enabled: true, mode: "telegram" })}::jsonb, now(), NULL)
    ON CONFLICT ("key") DO NOTHING`;
  const row = await read(KEY);
  return (row?.updatedAt ?? new Date()).toISOString();
}

/**
 * The list the bot last sent (telegram.ts): replies' numbers are positions in it, until the next
 * run's list replaces it.
 */
export type TelegramList = {
  runId: string;
  /** In the order numbered: 1 is the first. */
  candidateIds: string[];
  headlines: string[];
  sentAt: string;
  /** When its run was made: only a newer run gets a list (lists from before 22 Dec 2026: none). */
  runCreatedAt?: string;
};

const LIST_KEY = "telegram-list";

export async function getTelegramList(): Promise<TelegramList | null> {
  const row = await read(LIST_KEY);
  const v = row?.value as Partial<TelegramList> | undefined;
  if (!v?.runId || !Array.isArray(v.candidateIds)) return null;
  return {
    runId: v.runId,
    candidateIds: v.candidateIds,
    headlines: Array.isArray(v.headlines) ? v.headlines : [],
    sentAt: v.sentAt ?? "",
    ...(typeof v.runCreatedAt === "string" && { runCreatedAt: v.runCreatedAt }),
  };
}

export async function setTelegramList(list: TelegramList): Promise<void> {
  await write(LIST_KEY, list, null);
}
