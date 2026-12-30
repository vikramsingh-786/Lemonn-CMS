import { after, connection } from "next/server";
import { autopilotUserId } from "@/features/articles/autopilot";
import { handleTelegramUpdate, verifyTelegramSecret } from "@/features/articles/telegram";
import { scheduleTick } from "@/features/research/continue";
import { isDatabaseUnavailable } from "@/lib/db-errors";
import { telegramConfig } from "@/lib/env";
import { answerTelegramButton } from "@/lib/telegram";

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
    await handleTelegramUpdate(update, autopilotUserId).catch(async (e: unknown) => {
      console.error("telegram update failed", e);
      // The database down: the tapper is told, instead of a button that seems to do nothing.
      const tap = (update as { callback_query?: { id?: unknown } }).callback_query;
      if (isDatabaseUnavailable(e) && typeof tap?.id === "string")
        await answerTelegramButton(
          config,
          tap.id,
          "The newsroom's database is unavailable right now: tap again later.",
        ).catch(() => {});
    });
  // A tap or a reply may have chosen drafts: the tick runs at once (in the background), so a
  // draft tapped Publish goes out now, not at the next cron tick (research/continue.ts).
  const u = update as { callback_query?: unknown; message?: unknown } | null;
  if (u?.callback_query || u?.message)
    after(() => scheduleTick(new URL(request.url).origin, 0).then(() => {}));
  return new Response(null, { status: 200 });
}
