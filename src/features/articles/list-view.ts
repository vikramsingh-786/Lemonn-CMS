import type { ArticleSummary } from "./types";

/**
 * Where an article sits on /articles. Approved articles are split by where they stand with
 * WordPress: still to send (never sent, or text or image changed since), or already there.
 */
export type ListView = "draft" | "to_send" | "sent" | "rejected";

/**
 * A /articles filter, as named in ?view= links. Here, not in the list (a client module): the
 * page reads ?view= on the server, and a server can't call a client module's function (until
 * Dec 2026 every ?view= link crashed with "This page couldn't load").
 */
export function isListFilter(value: string): value is ListView | "all" {
  return ["all", "draft", "to_send", "sent", "rejected"].includes(value);
}

export function listView(
  a: Pick<ArticleSummary, "status" | "needsSend" | "wordpressStatus">,
): ListView {
  if (a.status === "draft") return "draft";
  if (a.status === "rejected") return "rejected";
  return a.wordpressStatus !== null && !a.needsSend ? "sent" : "to_send";
}

/** What `needsSend` is worked out from: the article row, its last send and its image. */
export type SendState = {
  status: string;
  version: number;
  wpPostId: number | null;
  /** The article's version at its last send to WordPress (null: never sent). */
  lastSentVersion: number | null;
  image: { wpMediaId: number | null } | null;
};

/**
 * An approved article WordPress doesn't have as it is now: never sent, text edited since the last
 * send, or a new image since then.
 */
export function needsSend(a: SendState): boolean {
  return (
    a.status === "ready" &&
    (a.wpPostId === null ||
      a.lastSentVersion === null ||
      a.lastSentVersion < a.version ||
      (a.image !== null && a.image.wpMediaId === null))
  );
}

/** Editors still have work on it: in editing, or approved and not (fully) in WordPress yet. */
export function hasOpenWork(a: SendState): boolean {
  return a.status === "draft" || needsSend(a);
}
