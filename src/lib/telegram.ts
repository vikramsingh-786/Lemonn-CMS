import "server-only";
import type { TelegramConfig } from "./env";

/**
 * The Telegram Bot API, the few methods the newsroom bot uses. The token is only in the request
 * URL, never in errors or logs.
 */
const API = "https://api.telegram.org";
const TIMEOUT_MS = 15_000;

export class TelegramError extends Error {}

async function call<T>(config: TelegramConfig, method: string, body: object): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API}/bot${config.token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "no-store",
    });
  } catch {
    throw new TelegramError(`Telegram ${method} couldn't be reached`);
  }
  const data = (await res.json().catch(() => null)) as {
    ok?: boolean;
    result?: T;
    description?: string;
  } | null;
  if (!res.ok || !data?.ok)
    throw new TelegramError(
      `Telegram ${method} failed (HTTP ${res.status})${data?.description ? `: ${data.description.slice(0, 200)}` : ""}`,
    );
  return data.result as T;
}

/** A row of buttons under a message; each sends its `data` back as a callback query. */
export type TelegramButtons = { text: string; callback_data: string }[][];

/** Plain text (no markup to escape), links shown as they are; buttons under it if given. */
export async function sendTelegram(
  config: TelegramConfig,
  chatId: string,
  text: string,
  buttons?: TelegramButtons,
): Promise<void> {
  await call(config, "sendMessage", {
    chat_id: chatId,
    text: text.slice(0, 4096),
    link_preview_options: { is_disabled: true },
    ...(buttons && { reply_markup: { inline_keyboard: buttons } }),
  });
}

/** Replaces a message's text and drops (or replaces) its buttons. */
export async function editTelegram(
  config: TelegramConfig,
  chatId: string,
  messageId: number,
  text: string,
  buttons: TelegramButtons = [],
): Promise<void> {
  await call(config, "editMessageText", {
    chat_id: chatId,
    message_id: messageId,
    text: text.slice(0, 4096),
    link_preview_options: { is_disabled: true },
    reply_markup: { inline_keyboard: buttons },
  });
}

/** The small note Telegram shows after a button is tapped (it stops the button's spinner). */
export async function answerTelegramButton(
  config: TelegramConfig,
  callbackId: string,
  text: string,
): Promise<void> {
  await call(config, "answerCallbackQuery", {
    callback_query_id: callbackId,
    text: text.slice(0, 200),
  });
}

/** To every allowed chat; one failing chat doesn't stop the others. Returns how many got it. */
export async function broadcastTelegram(
  config: TelegramConfig,
  text: string,
  buttons?: TelegramButtons,
): Promise<number> {
  const sent = await Promise.allSettled(
    config.chatIds.map((id) => sendTelegram(config, id, text, buttons)),
  );
  for (const r of sent)
    if (r.status === "rejected") console.error("telegram send failed", r.reason);
  return sent.filter((r) => r.status === "fulfilled").length;
}

/** Where the bot's updates go now ("" when nowhere). */
export async function getTelegramWebhook(config: TelegramConfig): Promise<string> {
  const info = await call<{ url?: string }>(config, "getWebhookInfo", {});
  return info.url ?? "";
}

/** Points the bot's updates (messages and button taps) at `url`, signed with the webhook secret. */
export async function setTelegramWebhook(config: TelegramConfig, url: string): Promise<void> {
  await call(config, "setWebhook", {
    url,
    secret_token: config.secret,
    allowed_updates: ["message", "callback_query"],
    drop_pending_updates: true,
  });
}
