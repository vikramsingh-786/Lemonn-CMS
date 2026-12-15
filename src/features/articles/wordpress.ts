import "server-only";
import type { WordPressConfig } from "@/lib/env";
import { normalizeBody } from "@/features/research/body-format";
import { parseBlocks } from "./markdown";
import type { WordPressFields, WordPressPayload } from "./wordpress-api";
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

/** What the source credit is built from: the story and the evidence its draft used. */
type SourceContext = {
  story: Pick<ArticleContext["story"], "publisher" | "url" | "evidence">;
  draft: Pick<ArticleContext["draft"], "officialEvidenceUrls" | "secondaryEvidenceUrls">;
};

/**
 * The source credit under the article, from what verification actually used (never the model):
 * the reporting publisher, then the official organisations whose own pages confirmed the facts,
 * or "other news reports" when only news supported them. A story checked only against news must
 * not claim official filings (SEBI-registered platform: attribution has to be true).
 */
export function sourceLine(context: SourceContext): string {
  const { publisher, url, evidence } = context.story;
  const credit = /^https?:\/\//i.test(url)
    ? `<a href="${escapeHtml(url)}" rel="nofollow noopener">${escapeHtml(publisher)}</a>`
    : escapeHtml(publisher);
  const official = new Set(context.draft.officialEvidenceUrls);
  const organisations = [
    ...new Set(
      evidence
        .filter((e) => e.kind === "primary" && official.has(e.url))
        .map((e) => e.organisation.trim())
        .filter(Boolean),
    ),
  ];
  const names = organisations.length > 3 ? [...organisations.slice(0, 3), "others"] : organisations;
  const rest =
    names.length > 0
      ? `, and official documents from ${names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`}`
      : context.draft.secondaryEvidenceUrls.length > 0
        ? ", and other news reports"
        : "";
  return `<p><em>Source: ${credit}${rest.replace(/[&<>"]/g, (ch) => escapeHtml(ch))}.</em></p>`;
}

/** Official documents listed under an article at most: the ones that carried its facts. */
const MAX_SOURCE_LINKS = 6;

/**
 * "Sources": a link to each official document verification read and the draft relied on (the
 * filing, the press release, the circular), so readers and search engines see the originals.
 * Built from verification's records, never the model. Empty when no official document was used:
 * the credit line then says what supported the story.
 */
export function sourcesHtml(context: SourceContext): string {
  const official = new Set(context.draft.officialEvidenceUrls);
  const seen = new Set<string>();
  const docs = context.story.evidence.filter((e) => {
    if (e.kind !== "primary" || !official.has(e.url) || seen.has(e.url)) return false;
    seen.add(e.url);
    return /^https?:\/\//i.test(e.url);
  });
  if (docs.length === 0) return "";
  const items = docs.slice(0, MAX_SOURCE_LINKS).map((e) => {
    const name = (e.title || "").trim() || e.organisation;
    return `<li><a href="${escapeHtml(e.url)}" rel="noopener">${escapeHtml(name)}</a> (${escapeHtml(e.organisation)})</li>`;
  });
  return `<h2>Sources</h2>\n<ul>${items.join("")}</ul>`;
}

/** The post for an article: its text, the source credit and the disclaimer, in the configured status (and categories, for ordinary posts). */
export function buildPost(
  article: Pick<Article, "headline" | "summary" | "body">,
  context: SourceContext,
  config: Pick<WordPressConfig, "status" | "categoryIds" | "disclaimer" | "postType">,
): WordPressPayload {
  const source = sourceLine(context);
  return {
    title: article.headline,
    content: [
      // The one format lemonn-website renders, even for a body an editor laid out by hand.
      bodyHtml(normalizeBody(article.body)),
      sourcesHtml(context),
      source,
      `<p><em>${escapeHtml(config.disclaimer)}</em></p>`,
    ]
      .filter(Boolean)
      .join("\n"),
    excerpt: article.summary,
    slug: slugOf(article.headline),
    status: config.status,
    // Only ordinary posts have categories (the lemonn_news post type has none).
    ...(config.postType === "posts" &&
      config.categoryIds.length > 0 && { categories: config.categoryIds }),
  };
}

/**
 * The post's ACF fields (the "Lemonn News" field group): its category (the lemonn_news post type
 * has no category taxonomy, so a text field named `category` holds it for the website), and the
 * seo group: SEO title, description, and the tags as keywords. canonical is left to the page itself
 * (pointing it at the source publisher would hand them the search credit). Ordinary posts get none.
 */
export function buildFields(
  article: Pick<Article, "seoTitle" | "seoDescription" | "tags" | "category">,
  config: Pick<WordPressConfig, "postType">,
): WordPressFields {
  if (config.postType === "posts") return {};
  return {
    category: article.category,
    seo: {
      title: article.seoTitle,
      description: article.seoDescription,
      keywords: article.tags.join(", "),
    },
  };
}

/** Where an admin edits the post in wp-admin. */
export const editLink = (config: Pick<WordPressConfig, "url">, postId: number) =>
  `${config.url}/wp-admin/post.php?post=${postId}&action=edit`;
