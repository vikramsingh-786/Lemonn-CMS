import { connection } from "next/server";
import { autopilotUserId } from "@/features/articles/autopilot";
import { handleTelegramUpdate, verifyTelegramSecret } from "@/features/articles/telegram";
import { telegramConfig } from "@/lib/env";

/**
 * Telegram's webhook (the autopilot's tick registers it: ensureTelegramWebhook): replies to the bot's
 * draft lists. Only Telegram knows the secret header. Always answers 200 once verified, so
 * Telegram doesn't send the same message again; failures are logged.
 */
export const maxDuration = 60;

export async function POST(request: Request) {
  await connection();
  const config = telegramConfig();
  if (!config) return new Response(null, { status: 404 });
  if (!verifyTelegramSecret(request.headers.get("x-telegram-bot-api-secret-token"), config))
    return new Response(null, { status: 401 });
  const update = await request.json().catch(() => null);
  if (update && typeof update === "object")
    await handleTelegramUpdate(update, autopilotUserId).catch((e: unknown) =>
      console.error("telegram update failed", e),
    );
  return new Response(null, { status: 200 });
}
