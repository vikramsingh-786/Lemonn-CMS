"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import {
  getAutopilot,
  setAutopilot,
  type AutopilotMode,
} from "@/features/articles/autopilot-settings";
import { notifyDrafts } from "@/features/articles/telegram";
import { createTestRun } from "@/features/research/test-run";
import { getCurrentUser } from "@/lib/auth";
import { telegramConfig } from "@/lib/env";
import { can } from "@/lib/roles";
import { setTelegramWebhook, TelegramError } from "@/lib/telegram";

async function admin(): Promise<{ error: string } | { me: { id: string } }> {
  const me = await getCurrentUser();
  if (!me) return { error: "Your session has ended. Sign in again." };
  if (!can(me.role, "runs:manage")) return { error: "Only admins can change the autopilot." };
  return { me };
}

/**
 * The autopilot: off, on for every draft, or on for the drafts chosen on Telegram (admins).
 * Applies from the next background tick.
 */
export async function switchAutopilot(
  choice: "off" | AutopilotMode,
): Promise<{ error: string | null }> {
  const who = await admin();
  if ("error" in who) return { error: who.error };
  if (choice === "telegram" && !telegramConfig())
    return { error: "Set TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET in Vercel first." };
  await setAutopilot(choice !== "off", who.me.id, choice === "off" ? "all" : choice);
  revalidatePath("/settings/schedule");
  return { error: null };
}

/** Points the bot at this deployment's webhook, so replies reach the CMS (admins). */
export async function connectTelegram(): Promise<{ error: string | null }> {
  const who = await admin();
  if ("error" in who) return { error: who.error };
  const config = telegramConfig();
  if (!config)
    return { error: "Set TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET in Vercel first." };
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host");
  if (!host) return { error: "Couldn't tell this site's address." };
  const proto = h.get("x-forwarded-proto") ?? "https";
  try {
    await setTelegramWebhook(config, `${proto}://${host}/api/telegram/webhook`);
  } catch (e) {
    return { error: e instanceof TelegramError ? e.message : "Couldn't reach Telegram." };
  }
  return { error: null };
}

/**
 * A test run (test-run.ts): three sample drafts, no provider calls, so the Telegram list, choosing
 * and the WordPress send (as drafts) can be tried for free (admins). In Telegram mode the list is
 * sent at once.
 */
export async function sendTestRun(): Promise<{ error: string | null; notice?: string }> {
  const me = await getCurrentUser();
  if (!me) return { error: "Your session has ended. Sign in again." };
  if (!can(me.role, "runs:manage")) return { error: "Only admins can send a test run." };
  const setting = await getAutopilot();
  if (!setting.enabled)
    return { error: "Turn the autopilot on first: a test run is for trying its flow." };
  await createTestRun(`${me.name} (test run)`, me.id);
  if (setting.mode === "telegram" && setting.updatedAt) {
    const sent = await notifyDrafts(setting.updatedAt).catch(() => false);
    return {
      error: null,
      notice: sent
        ? "Test run made: its drafts are in Telegram."
        : "Test run made: its drafts come to Telegram within 5 minutes.",
    };
  }
  return {
    error: null,
    notice:
      "Test run made: the autopilot sends its drafts to WordPress as drafts within 5 minutes.",
  };
}
