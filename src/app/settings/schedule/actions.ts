"use server";

import { autopilotSince } from "@/features/articles/autopilot-settings";
import { notifyDrafts } from "@/features/articles/telegram";
import { createTestRun } from "@/features/research/test-run";
import { getCurrentUser } from "@/lib/auth";
import { telegramConfig } from "@/lib/env";
import { can } from "@/lib/roles";

/**
 * A test run (test-run.ts): three sample drafts, no provider calls, so the Telegram list, choosing
 * and the WordPress send (as drafts) can be tried for free (admins). The list is sent at once.
 */
export async function sendTestRun(): Promise<{ error: string | null; notice?: string }> {
  const me = await getCurrentUser();
  if (!me) return { error: "Your session has ended. Sign in again." };
  if (!can(me.role, "runs:manage")) return { error: "Only admins can send a test run." };
  if ((telegramConfig()?.chatIds.length ?? 0) === 0)
    return {
      error: "Set up the Telegram bot first (TELEGRAM_* in Vercel): a test run tries its flow.",
    };
  const since = await autopilotSince();
  await createTestRun(`${me.name} (test run)`, me.id);
  const sent = await notifyDrafts(since).catch(() => false);
  return {
    error: null,
    notice: sent
      ? "Test run made: its drafts are in Telegram."
      : "Test run made: its drafts come to Telegram within 5 minutes.",
  };
}
