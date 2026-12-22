import type { TelegramButtons } from "@/lib/telegram";
import type { Article } from "./types";

/**
 * The history note a "Try again" tap on a held article writes: the autopilot reads only its notes
 * after the last one (autopilot.ts), so the hold and the counted tries start over.
 */
export const RETRY_NOTE = "Autopilot: try again";
export const HELD_NOTE = "Autopilot: held for an editor";

/** The history since the last "Try again", oldest first. */
export function sinceRetry(a: Article): Article["history"] {
  let i = -1;
  a.history.forEach((e, n) => {
    if (e.note.startsWith(RETRY_NOTE)) i = n;
  });
  return a.history.slice(i + 1);
}

/** The "Try again" button under a hold message. */
export const retryButton = (articleId: string): TelegramButtons => [
  [{ text: "🔁 Try again (Fix with AI)", callback_data: `r:${articleId}` }],
];
