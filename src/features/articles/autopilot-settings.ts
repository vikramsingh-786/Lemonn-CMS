import "server-only";
import { db } from "@/lib/db";

/**
 * The autopilot switch (Settings → Schedule): drafts are fixed, approved, given a banner and
 * published to WordPress by themselves (autopilot.ts), either all of them or only the ones chosen
 * on Telegram (telegram.ts). Kept in the AppSetting table, read with SQL.
 */
export type AutopilotMode = "all" | "telegram";

export type AutopilotSetting = {
  enabled: boolean;
  /** all: every draft. telegram: only the drafts chosen in reply to the bot's list. */
  mode: AutopilotMode;
  /** When it was last switched, and by whom (null: never switched). */
  updatedAt: string | null;
  updatedBy: string | null;
};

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

export async function getAutopilot(): Promise<AutopilotSetting> {
  const row = await read(KEY);
  const value = (row?.value ?? {}) as { enabled?: unknown; mode?: unknown };
  return {
    enabled: value.enabled === true,
    mode: value.mode === "telegram" ? "telegram" : "all",
    updatedAt: row ? row.updatedAt.toISOString() : null,
    updatedBy: row?.name ?? null,
  };
}

export async function setAutopilot(
  enabled: boolean,
  /** Null: the app itself (the default turned on, ensureTelegramDefault). */
  userId: string | null,
  mode: AutopilotMode = "all",
): Promise<void> {
  await write(KEY, { enabled, mode }, userId);
}

/**
 * On by default in Telegram mode (21 Dec 2026): when the Telegram bot is set up
 * (`telegramReady`) and no admin has ever switched the autopilot, it is switched on as
 * "Chosen on Telegram" from now, so the next finished run's drafts come to the chats; nothing
 * is published until someone taps Publish. An admin's choice, Off included, is never changed:
 * once the setting exists this does nothing. Returns the setting to use.
 */
export async function ensureTelegramDefault(
  setting: AutopilotSetting,
  telegramReady: boolean,
): Promise<AutopilotSetting> {
  if (setting.updatedAt || !telegramReady) return setting;
  // Only the first caller writes it (two ticks at once keep one start time).
  await db().$executeRaw`
    INSERT INTO "AppSetting" ("key", "value", "updatedAt", "updatedById")
    VALUES (${KEY}, ${JSON.stringify({ enabled: true, mode: "telegram" })}::jsonb, now(), NULL)
    ON CONFLICT ("key") DO NOTHING`;
  return getAutopilot();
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
  };
}

export async function setTelegramList(list: TelegramList): Promise<void> {
  await write(LIST_KEY, list, null);
}
