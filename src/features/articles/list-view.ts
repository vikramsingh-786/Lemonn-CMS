import type { ArticleSummary } from "./types";

/**
 * Where an article sits on /articles. Approved articles are split by where they stand with
 * WordPress: still to send (never sent, or text or image changed since), or already there.
 */
export type ListView = "draft" | "to_send" | "sent" | "rejected";

export function listView(
  a: Pick<ArticleSummary, "status" | "needsSend" | "wordpressStatus">,
): ListView {
  if (a.status === "draft") return "draft";
  if (a.status === "rejected") return "rejected";
  return a.wordpressStatus !== null && !a.needsSend ? "sent" : "to_send";
}
