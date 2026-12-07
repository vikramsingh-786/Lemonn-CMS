import "server-only";
import type { WordPressConfig } from "@/lib/env";
import { parseBlocks } from "./markdown";
import type { Article, ArticleContext } from "./types";

/** What we send to WordPress's REST API (POST /wp-json/wp/v2/posts). */
export type WordPressPayload = {
  title: string;
  content: string;
  excerpt: string;
  slug: string;
  status: WordPressConfig["status"];
  categories?: number[];
};

/** What we keep from WordPress's answer. */
export type WordPressResult = { postId: number; link: string; status: string };

/** A failed WordPress call, with a message safe to show editors (no response bodies, no secrets). */
export class WordPressError extends Error {
  constructor(
    message: string,
    readonly httpStatus: number | null,
  ) {
    super(message);
    this.name = "WordPressError";
  }
}

const TIMEOUT_MS = 20_000;
const USER_AGENT = "LemonnNewsCMS/1.0 (+https://lemonn-cms.vercel.app)";

const escapeHtml = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

/** **bold** and *italic*, on text that is already escaped (the same subset as the editor). */
function inlineHtml(text: string): string {
  return escapeHtml(text)
    .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\*([^*\n]+)\*/g, "<em>$1</em>");
}

/**
 * The article body as HTML for WordPress, from the same Markdown subset the editor shows. Every
 * piece of text is escaped, so nothing an editor or the AI writes can become markup.
 */
export function bodyHtml(source: string): string {
  return parseBlocks(source)
    .map((b) => {
      switch (b.type) {
        case "h2":
        case "h3":
        case "p":
          return `<${b.type}>${inlineHtml(b.text)}</${b.type}>`;
        case "quote":
          return `<blockquote><p>${inlineHtml(b.text)}</p></blockquote>`;
        case "ul":
        case "ol":
          return `<${b.type}>${b.items.map((i) => `<li>${inlineHtml(i)}</li>`).join("")}</${b.type}>`;
      }
    })
    .join("\n");
}

/** A URL-safe slug from the headline: lower case, ASCII words joined by hyphens, at most 80 characters. */
export function slugOf(headline: string): string {
  const slug = headline
    .toLowerCase()
    .replace(/(\d),(?=\d)/g, "$1")
    .replace(/₹/g, "rs ")
    .replace(/%/g, " percent ")
    .replace(/&/g, " and ")
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug.length <= 80 ? slug : slug.slice(0, 80).replace(/-[^-]*$/, "");
}

/** The post for an article: its text, a source credit and the disclaimer, in the configured status and categories. */
export function buildPost(
  article: Pick<Article, "headline" | "summary" | "body">,
  context: Pick<ArticleContext, "story">,
  config: Pick<WordPressConfig, "status" | "categoryIds" | "disclaimer">,
): WordPressPayload {
  const { publisher, url } = context.story;
  const source = /^https?:\/\//i.test(url)
    ? `<p><em>Source: <a href="${escapeHtml(url)}" rel="nofollow noopener">${escapeHtml(publisher)}</a>, and official filings and releases.</em></p>`
    : `<p><em>Source: ${escapeHtml(publisher)}, and official filings and releases.</em></p>`;
  return {
    title: article.headline,
    content: [
      bodyHtml(article.body),
      source,
      `<p><em>${escapeHtml(config.disclaimer)}</em></p>`,
    ].join("\n"),
    excerpt: article.summary,
    slug: slugOf(article.headline),
    status: config.status,
    ...(config.categoryIds.length > 0 && { categories: config.categoryIds }),
  };
}

/** A plain-words message for a WordPress error status (and its error code, when it sent one). */
export function describeFailure(status: number, code?: string): string {
  if (status === 401)
    return "WordPress refused the username or application password (401). Check WORDPRESS_USERNAME and WORDPRESS_APP_PASSWORD.";
  if (status === 403) {
    if (code === "rest_cannot_create" || code === "rest_cannot_edit")
      return "This WordPress user isn't allowed to create or edit posts (403). Give it the Editor or Administrator role.";
    if (code) return `WordPress refused the request (403, ${code}).`;
    // No WordPress error code: the answer came from a firewall or proxy in front of WordPress.
    return "A firewall in front of WordPress blocked the request (403, not WordPress itself). It must allow the REST API from the internet; the Vercel logs show which firewall answered.";
  }
  if (status === 404)
    return "WordPress's REST API was not found (404). Check WORDPRESS_URL (the address before /wp-json).";
  if (status === 400)
    return code === "rest_invalid_param"
      ? "WordPress rejected a field (400). Check WORDPRESS_CATEGORY_IDS: every id must exist."
      : "WordPress rejected the post (400).";
  if (status === 429) return "WordPress is limiting requests (429). Try again in a minute.";
  if (status >= 500) return `WordPress had an error (${status}). Try again later.`;
  return `WordPress answered ${status}.`;
}

type Fetch = typeof fetch;

async function call(
  config: WordPressConfig,
  path: string,
  init: { method: "POST" | "DELETE"; body?: unknown },
  fetchFn: Fetch,
): Promise<Response> {
  const auth = Buffer.from(`${config.username}:${config.appPassword}`).toString("base64");
  try {
    return await fetchFn(`${config.url}/wp-json/wp/v2${path}`, {
      method: init.method,
      headers: {
        Authorization: `Basic ${auth}`,
        Accept: "application/json",
        // Some firewalls block requests that don't say what they are.
        "User-Agent": USER_AGENT,
        ...(init.body !== undefined && { "Content-Type": "application/json" }),
      },
      ...(init.body !== undefined && { body: JSON.stringify(init.body) }),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    const timeout = e instanceof Error && e.name === "TimeoutError";
    throw new WordPressError(
      timeout
        ? `WordPress didn't answer within ${TIMEOUT_MS / 1000} seconds.`
        : "Couldn't reach WordPress. Check WORDPRESS_URL and that the site is open to the internet.",
      null,
    );
  }
}

/**
 * The error for a failed answer. What answered (WordPress's error code, or a firewall's server and
 * ray headers and the start of its page) goes to the server log for debugging; never shown to
 * editors, and the request's credentials are never logged.
 */
async function failure(response: Response): Promise<WordPressError> {
  const text = await response.text().catch(() => "");
  let code: string | undefined;
  try {
    const body = JSON.parse(text) as { code?: unknown };
    if (typeof body?.code === "string") code = body.code;
  } catch {}
  const header = (name: string) => response.headers.get(name) ?? undefined;
  console.error("WordPress request failed", {
    status: response.status,
    code,
    server: header("server"),
    cfRay: header("cf-ray"),
    amzCfId: header("x-amz-cf-id"),
    contentType: header("content-type"),
    body: text.replace(/\s+/g, " ").slice(0, 300),
  });
  return new WordPressError(describeFailure(response.status, code), response.status);
}

/**
 * Creates the post, or updates `existingId`. A post deleted in WordPress since (404 on update) is
 * created again, so "send" always ends with a post.
 */
export async function pushPost(
  config: WordPressConfig,
  post: WordPressPayload,
  existingId: number | null,
  fetchFn: Fetch = fetch,
): Promise<WordPressResult & { created: boolean }> {
  let response =
    existingId !== null
      ? await call(config, `/posts/${existingId}`, { method: "POST", body: post }, fetchFn)
      : null;
  if (response?.status === 404) response = null; // gone in WordPress: make a new one
  const created = response === null;
  response ??= await call(config, "/posts", { method: "POST", body: post }, fetchFn);
  if (!response.ok) throw await failure(response);
  const data = (await response.json().catch(() => null)) as {
    id?: unknown;
    link?: unknown;
    status?: unknown;
  } | null;
  if (typeof data?.id !== "number")
    throw new WordPressError("WordPress answered without a post id.", response.status);
  return {
    postId: data.id,
    link: typeof data.link === "string" ? data.link : `${config.url}/?p=${data.id}`,
    status: typeof data.status === "string" ? data.status : post.status,
    created,
  };
}

/** Moves a post to WordPress's trash (used when two sends raced and both created a post). */
export async function trashPost(
  config: WordPressConfig,
  postId: number,
  fetchFn: Fetch = fetch,
): Promise<void> {
  await call(config, `/posts/${postId}`, { method: "DELETE" }, fetchFn).catch(() => undefined);
}

/** Where an admin edits the post in wp-admin. */
export const editLink = (config: Pick<WordPressConfig, "url">, postId: number) =>
  `${config.url}/wp-admin/post.php?post=${postId}&action=edit`;
