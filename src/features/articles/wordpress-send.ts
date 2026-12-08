"use client";

import type { Article, WordPressPrepared } from "./types";
import {
  deleteMedia,
  pushPost,
  trashPost,
  uploadMedia,
  withImage,
  WordPressError,
} from "./wordpress-api";
import { forgetWordPressLogin, readWordPressLogin, type WordPressLogin } from "./wordpress-login";

/** How one send ended, for the editor and for "Send all approved". */
export type SendOutcome =
  | {
      kind: "sent";
      article: Article;
      /** Set when the post was saved but its SEO fields weren't. */
      fieldsNote?: string;
    }
  | { kind: "dry_run" }
  /** Browser sending, no shared login and none saved in this browser: ask for one. */
  | { kind: "needs_login" }
  | {
      kind: "failed";
      message: string;
      status: number | null;
      /** No point trying other articles: WordPress can't be reached or refuses the login. */
      blocking: boolean;
    };

/** POST to one of an article's WordPress routes; the answer, or a message and status. */
async function route<T>(
  articleId: string,
  path: string,
  body: unknown,
): Promise<{ data: T } | { error: string; status: number }> {
  const response = await fetch(`/api/articles/${articleId}/wordpress${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await response.json().catch(() => null)) as
    (T & { error?: undefined }) | { error: { message: string } } | null;
  if (!response.ok || !data || data.error)
    return {
      error: data?.error?.message ?? `Sending to WordPress failed (${response.status}).`,
      status: response.status,
    };
  return { data };
}

/**
 * Sends one ready article to WordPress. Server mode: the server sends it. Browser mode: the server
 * checks the article and builds the post, this browser (on the company VPN, past the site's
 * firewall) sends it with the shared login from the server's settings or the admin's own, and the
 * server records the post id, link and status.
 */
export async function sendArticle(
  articleId: string,
  version: number,
  mode: "browser" | "server",
  login?: WordPressLogin,
): Promise<SendOutcome> {
  const failed = (message: string, status: number | null, blocking = false): SendOutcome => ({
    kind: "failed",
    message,
    status,
    blocking,
  });
  try {
    let outcome: { data: Article } | { error: string; status: number };
    if (mode === "server") {
      outcome = await route<Article>(articleId, "", { version });
    } else {
      const prepared = await route<WordPressPrepared>(articleId, "/prepare", { version });
      if ("error" in prepared) return failed(prepared.error, prepared.status);
      const { url, postType, dryRun, existingId, image, login: shared } = prepared.data;
      if (dryRun) {
        // WORDPRESS_DRY_RUN: show exactly what would be sent (never the password).
        console.info("WordPress dry run (nothing sent)", {
          request: `POST ${url}/wp-json/wp/v2/${postType}${existingId ? `/${existingId}` : ""}`,
          ...(image &&
            image.mediaId === null && {
              first: `POST ${url}/wp-json/wp/v2/media (${image.filename}, ${image.mimeType})`,
              ...(image.replacedMediaId && {
                last: `DELETE ${url}/wp-json/wp/v2/media/${image.replacedMediaId}?force=true`,
              }),
            }),
          body: prepared.data.post,
          ...(Object.keys(prepared.data.fields).length > 0 && {
            then: `POST ${url}/wp-json/acf/v3/${postType}/<post id>`,
            fields: prepared.data.fields,
          }),
        });
        return { kind: "dry_run" };
      }
      // The shared login from the server's settings, else this admin's own (asked once).
      const creds = shared ?? login ?? readWordPressLogin();
      if (!creds) return { kind: "needs_login" };
      const target = { url, postType, ...creds };
      let result;
      let uploaded: number | null = null;
      try {
        // The banner image first (once per image), then the post pointing at it.
        if (image && image.mediaId === null) {
          const bytes = await fetch(image.path).then((r) => (r.ok ? r.blob() : null));
          if (!bytes) return failed("Couldn't load this article's image from the CMS.", null);
          uploaded = await uploadMedia(target, {
            data: bytes,
            mimeType: image.mimeType,
            filename: image.filename,
            alt: image.alt,
          });
        }
        const { post, fields } = withImage(
          prepared.data.post,
          prepared.data.fields,
          uploaded ?? image?.mediaId ?? null,
          postType,
        );
        result = await pushPost(target, post, existingId, fetch, fields);
      } catch (e) {
        const status = e instanceof WordPressError ? e.httpStatus : null;
        if (status === 401 && !shared) forgetWordPressLogin();
        return failed(
          status === 401 && shared
            ? "WordPress refused the saved login (401). Check WORDPRESS_USERNAME and WORDPRESS_APP_PASSWORD in Vercel, then redeploy."
            : e instanceof WordPressError
              ? e.message
              : "Sending to WordPress failed.",
          status,
          // Unreachable, firewall, or login refused: every other article would fail the same way.
          status === null || status === 401 || status === 403,
        );
      }
      outcome = await route<Article>(articleId, "/record", {
        version,
        existingId,
        result,
        ...(uploaded !== null && { mediaId: uploaded }),
      });
      // Not recorded (another tab sent or saved first): don't leave a second post behind.
      if ("error" in outcome && result.created) await trashPost(target, result.postId);
      // The post now shows the new image: the one it replaced leaves the Media Library.
      if (!("error" in outcome) && uploaded !== null && image?.replacedMediaId)
        await deleteMedia(target, image.replacedMediaId);
    }
    if ("error" in outcome) return failed(outcome.error, outcome.status);
    const fieldsNote = outcome.data.history.at(-1)?.note.match(/SEO fields not saved: .*/)?.[0];
    return { kind: "sent", article: outcome.data, ...(fieldsNote && { fieldsNote }) };
  } catch {
    return failed("Could not reach the server. Nothing was recorded.", null, true);
  }
}
