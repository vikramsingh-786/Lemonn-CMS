import "server-only";
import type { WordPressConfig } from "@/lib/env";
import { parseBlocks } from "./markdown";
import type { WordPressPayload } from "./wordpress-api";
import type { Article, ArticleContext } from "./types";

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

/** Where an admin edits the post in wp-admin. */
export const editLink = (config: Pick<WordPressConfig, "url">, postId: number) =>
  `${config.url}/wp-admin/post.php?post=${postId}&action=edit`;
