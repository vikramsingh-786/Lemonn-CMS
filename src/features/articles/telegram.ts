import "server-only";
import { timingSafeEqual } from "node:crypto";
import { formatIst } from "@/features/dashboard/format";
import { getRun } from "@/features/research/run-store";
import { db } from "@/lib/db";
import { telegramConfig, type TelegramConfig } from "@/lib/env";
import {
  answerTelegramButton,
  broadcastTelegram,
  editTelegram,
  getTelegramWebhook,
  sendTelegram,
  setTelegramWebhook,
  type TelegramButtons,
} from "@/lib/telegram";
import {
  findTelegramList,
  getTelegramList,
  setTelegramList,
  telegramListKey,
  type TelegramList,
} from "./autopilot-settings";
import { articleForDraft, getArticle } from "./store";
import { HELD_NOTE, RETRY_NOTE, sinceRetry } from "./autopilot-retry";
import type { Article } from "./types";

/**
 * Choosing drafts on Telegram (the autopilot is always on with the bot). When a research run finishes, the bot
 * sends its drafts numbered, one message each with "Publish" and "Skip" buttons; tapping Publish
 * (or replying with numbers, "1 2 5") chooses those for the autopilot, which fixes, approves and
 * publishes them one every 5 minutes. A list's buttons work at any time, after later runs too (23 Dec
 * 2026), until cleanup deletes the run; typed replies ("1 2 5", "all", "none") are for the latest list.
 * Only replies from TELEGRAM_CHAT_IDS count; anyone may send /start to learn their chat id.
 */

/** The history note that marks a draft chosen (autopilot.ts reads it). */
export const CHOSEN_NOTE = "Autopilot: chosen on Telegram";

export const isChosen = (a: Article) => a.history.some((e) => e.note.startsWith(CHOSEN_NOTE));

/** Only Telegram knows the secret: it sends it with every update. */
export function verifyTelegramSecret(header: string | null, config: TelegramConfig): boolean {
  if (!header) return false;
  const a = Buffer.from(header);
  const b = Buffer.from(config.secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Sends the newest finished run's drafts as a numbered list, once per run, for runs that started
 * after `since` (when the autopilot was switched on). Returns whether a list was sent.
 */
export async function notifyDrafts(since: string): Promise<boolean> {
  const config = telegramConfig();
  if (!config || config.chatIds.length === 0) return false;
  const latest = await db().researchRun.findFirst({
    where: { stage: "completed", createdAt: { gte: new Date(since) } },
    orderBy: { createdAt: "desc" },
    select: { id: true, createdAt: true },
  });
  if (!latest) return false;
  const current = await getTelegramList();
  if (current?.runId === latest.id) return false;
  // Only a run newer than the last list's: when that run is deleted (a test run, say), the run
  // before it is the latest again, and its list was already sent. (A list saved before 22 Dec 2026
  // has no run time: its sending time stands in.)
  const lastAt = Date.parse(current?.runCreatedAt ?? current?.sentAt ?? "");
  if (Number.isFinite(lastAt) && latest.createdAt.getTime() <= lastAt) return false;
  const run = await getRun(latest.id);
  const drafts = run?.drafts ?? [];
  if (drafts.length === 0) return false;
  const list: TelegramList = {
    runId: latest.id,
    candidateIds: drafts.map((d) => d.candidateId),
    headlines: drafts.map((d) => d.headline),
    sentAt: new Date().toISOString(),
    runCreatedAt: latest.createdAt.toISOString(),
  };
  // Saved before sending: a second tick never sends the same list twice.
  await setTelegramList(list);
  await broadcastTelegram(
    config,
    `${run?.test ? "[TEST] " : ""}Drafts of the ${formatIst(latest.createdAt.toISOString())} ${run?.test ? "test run (sample drafts, saved in WordPress as drafts only)" : "run"} (${drafts.length}). ` +
      'Tap Publish under the ones to put on the website, or reply with their numbers ("1 2 5", ' +
      '"all", "none"). The buttons keep working after later runs too. They go live one every 5 ' +
      "minutes.",
  );
  for (const [i, headline] of list.headlines.entries())
    await broadcastTelegram(config, `${i + 1}. ${headline}`, draftButtons(list, i + 1));
  return true;
}

function draftButtons(list: TelegramList, n: number): TelegramButtons {
  const key = telegramListKey(list);
  return [
    [
      { text: "✅ Publish", callback_data: `p:${key}:${n}` },
      { text: "❌ Skip", callback_data: `s:${key}:${n}` },
    ],
  ];
}

/** What a reply asks for: numbers, all, or none (Hinglish too). Null: not a choice. */
export function parseChoice(text: string): { all: true } | { none: true } | number[] | null {
  const t = text.trim().toLowerCase();
  if (/^(all|sab|sabhi|saare|sare)\b/.test(t)) return { all: true };
  if (/^(none|no|nothing|kuch nahi|kuch nhi|koi nahi|koi nhi|skip)\b/.test(t))
    return { none: true };
  const numbers = [...t.matchAll(/\d+/g)].map((m) => Number(m[0]));
  return numbers.length > 0 ? [...new Set(numbers)] : null;
}

type Update = {
  callback_query?: ButtonTap;
  message?: {
    text?: string;
    chat?: { id?: number | string };
    from?: { first_name?: string; username?: string };
  };
};

/** One message to the bot. Never throws for a bad message: it answers in the chat. */
export async function handleTelegramUpdate(update: Update, autopilotUserId: () => Promise<string>) {
  const config = telegramConfig();
  if (config && update.callback_query) {
    await handleButton(config, update.callback_query, autopilotUserId);
    return;
  }
  const message = update.message;
  if (!config || !message?.chat?.id || typeof message.text !== "string") return;
  const chatId = String(message.chat.id);
  const reply = (text: string) => sendTelegram(config, chatId, text);
  const text = message.text;

  if (/^\/(start|id)\b/.test(text)) {
    await reply(
      config.chatIds.includes(chatId)
        ? `This chat (${chatId}) chooses the drafts to publish.`
        : `Your chat id is ${chatId}. Add it to TELEGRAM_CHAT_IDS in Vercel so your replies choose drafts.`,
    );
    return;
  }
  if (!config.chatIds.includes(chatId)) return; // a stranger: no answer beyond /start

  const choice = parseChoice(text);
  if (!choice) {
    await reply(
      'Tap Publish under a draft, or reply with the numbers to publish, e.g. "1 2 5", or "all" / "none".',
    );
    return;
  }
  const list = await getTelegramList();
  if (!list) {
    await reply("There's no list of drafts yet: it comes when the next research run finishes.");
    return;
  }
  if ("none" in choice) {
    await reply("OK, nothing more from this list will be published.");
    return;
  }
  const count = list.candidateIds.length;
  const positions = "all" in choice ? list.candidateIds.map((_, i) => i + 1) : choice;
  const who = message.from?.first_name || message.from?.username || "Telegram";
  const { chosen, already, done, missing } = await choose(
    list,
    positions,
    who,
    await autopilotUserId(),
  );
  const parts = [
    chosen.length > 0 &&
      `Chosen: ${chosen.join(", ")}. Publishing starts within 5 minutes, then one every 5 minutes.`,
    already.length > 0 && `Already chosen: ${already.join(", ")}.`,
    done.length > 0 && `Already published or rejected: ${done.join(", ")}.`,
    missing.length > 0 && `Not in the list (1-${count}): ${missing.join(", ")}.`,
  ].filter(Boolean);
  await reply(parts.join("\n") || "Nothing to choose.");
}

type Chosen = { chosen: number[]; already: number[]; done: number[]; missing: number[] };

/** Marks the drafts at `positions` (1-based) of `list` chosen by `who`. */
async function choose(
  list: TelegramList,
  positions: number[],
  who: string,
  userId: string,
): Promise<Chosen> {
  const out: Chosen = { chosen: [], already: [], done: [], missing: [] };
  for (const n of positions) {
    if (n < 1 || n > list.candidateIds.length) {
      out.missing.push(n);
      continue;
    }
    const article = await articleForDraft(list.runId, list.candidateIds[n - 1]!, userId);
    if (!article) out.missing.push(n);
    else if (article.wordpress || article.status === "rejected") out.done.push(n);
    else if (isChosen(article)) out.already.push(n);
    else {
      await db().articleEvent.create({
        data: {
          articleId: article.id,
          kind: "autopilot",
          note: `${CHOSEN_NOTE} by ${who}.`,
          version: article.version,
          userId,
        },
      });
      out.chosen.push(n);
    }
  }
  return out;
}

type ButtonTap = {
  id: string;
  data?: string;
  from?: { first_name?: string; username?: string };
  message?: { message_id: number; chat?: { id?: number | string } };
};

/** A tap on a draft's Publish or Skip button. */
async function handleButton(config: TelegramConfig, tap: ButtonTap, userId: () => Promise<string>) {
  const chatId = tap.message?.chat?.id !== undefined ? String(tap.message.chat.id) : null;
  const answer = (text: string) => answerTelegramButton(config, tap.id, text);
  if (!chatId || !tap.message || !config.chatIds.includes(chatId)) {
    await answer("This chat can't choose drafts.");
    return;
  }
  const messageId = tap.message.message_id;
  const who = tap.from?.first_name || tap.from?.username || "Telegram";
  const retry = /^r:([0-9a-f-]{36})$/.exec(tap.data ?? "");
  if (retry) {
    const article = await getArticle(retry[1]!);
    const held = !!article && sinceRetry(article).some((e) => e.note.startsWith(HELD_NOTE));
    if (!article || !held) {
      await answer(article ? "It isn't held any more." : "Not found.");
      return;
    }
    await db().articleEvent.create({
      data: {
        articleId: article.id,
        kind: "autopilot",
        note: `${RETRY_NOTE}, asked by ${who} on Telegram.`,
        version: article.version,
        userId: await userId(),
      },
    });
    await answer("Trying again.");
    await editTelegram(
      config,
      chatId,
      messageId,
      `Held: ${article.headline}\n🔁 ${who} asked to try again: Fix with AI and publish within 5 minutes.`,
    );
    return;
  }
  // Any list's buttons, at any time (23 Dec 2026): its run's drafts until cleanup deletes the run.
  const match = /^([ps]):([^:]+):(\d+)$/.exec(tap.data ?? "");
  const list = match ? await findTelegramList(match[2]!) : null;
  if (!match || !list) {
    await answer("This run's drafts are no longer kept (old runs are cleaned up).");
    return;
  }
  const n = Number(match[3]);
  const headline = list.headlines[n - 1] ?? "";
  if (match[1] === "s") {
    await answer("Skipped.");
    await editTelegram(config, chatId, messageId, `${n}. ${headline}\n❌ Skipped by ${who}`, [
      [{ text: "✅ Publish after all", callback_data: `p:${match[2]}:${n}` }],
    ]);
    return;
  }
  const result = await choose(list, [n], who, await userId());
  const status =
    result.chosen.length > 0
      ? `✅ Chosen by ${who}: published within 5 minutes of the one before`
      : result.already.length > 0
        ? "✅ Already chosen"
        : result.done.length > 0
          ? "Already published or rejected"
          : "Not found";
  await answer(status.replace(/^✅ /, ""));
  await editTelegram(config, chatId, messageId, `${n}. ${headline}\n${status}`);
}

const WEBHOOK_ROW = "telegram-webhook";
const WEBHOOK_CHECK_MS = 60 * 60_000;

/**
 * Connects the bot by itself (no button to press): at most once an hour, when the bot's webhook
 * isn't this site's production address (VERCEL_PROJECT_PRODUCTION_URL, set by Vercel), it is
 * pointed there, so Publish and Skip taps reach the CMS. Never throws.
 */
export async function ensureTelegramWebhook(now = Date.now()): Promise<void> {
  const config = telegramConfig();
  const host = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  if (!config || !host) return;
  try {
    const row = await db().workerTick.findUnique({ where: { id: WEBHOOK_ROW } });
    if (row && now - row.at.getTime() < WEBHOOK_CHECK_MS) return;
    await db().workerTick.upsert({
      where: { id: WEBHOOK_ROW },
      create: { id: WEBHOOK_ROW, at: new Date(now) },
      update: { at: new Date(now) },
    });
    const url = `https://${host.replace(/^https?:\/\//, "").replace(/\/+$/, "")}/api/telegram/webhook`;
    if ((await getTelegramWebhook(config)) !== url) await setTelegramWebhook(config, url);
  } catch (e) {
    console.error("telegram webhook check failed", e);
  }
}

/** A line to the chats about an article (published, held). Never throws. */
export async function tellChats(text: string, buttons?: TelegramButtons): Promise<void> {
  const config = telegramConfig();
  if (!config || config.chatIds.length === 0) return;
  await broadcastTelegram(config, text, buttons).catch((e: unknown) =>
    console.error("telegram broadcast failed", e),
  );
}
