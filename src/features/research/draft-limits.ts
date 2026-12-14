/** Field limits the prompt asks for; checked by draft-checks, never auto-fixed; shown live in the article editor. */
export const DRAFT_LIMITS = {
  headline: 110,
  seoTitle: 60,
  seoDescription: 155,
  // The whole article: sections, Key takeaways and FAQs (400-1000 until Dec 2026, when thin
  // drafts of about 300 words came through; the editorial standard is about 500-800).
  bodyWordsMin: 500,
  bodyWordsMax: 850,
  /** FAQ questions the prompt asks for, exactly; another count is flagged for the editor. */
  faqs: 5,
  /** Key takeaways bullets the prompt asks for, exactly. */
  takeaways: 5,
  summarySentencesMax: 2,
  tagsMin: 2,
  tagsMax: 5,
} as const;

/** Bullets under a body's "## Key takeaways" heading. */
export function takeawayCount(body: string): number {
  const lines = body.split("\n");
  const start = lines.findIndex((l) => /^##\s+Key takeaways?\b/i.test(l.trim()));
  if (start < 0) return 0;
  let n = 0;
  for (const line of lines.slice(start + 1)) {
    const l = line.trim();
    if (/^##\s/.test(l)) break;
    if (/^[-*]\s+\S/.test(l)) n++;
  }
  return n;
}

/** FAQ questions in a body: the "### …?" headings under its "## FAQs" heading. */
export function faqCount(body: string): number {
  const lines = body.split("\n");
  const start = lines.findIndex((l) => /^##\s+FAQs?\b/i.test(l.trim()));
  if (start < 0) return 0;
  let n = 0;
  for (const line of lines.slice(start + 1)) {
    const l = line.trim();
    if (/^##\s/.test(l)) break;
    if (/^###\s+.*\?$/.test(l)) n++;
  }
  return n;
}

/** Share of the SEO title's words that must come from the headline when the headline is too long. */
const SEO_TITLE_FROM_HEADLINE = 0.8;
const titleWords = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * The SEO title follows the headline: the headline itself when it fits (DRAFT_LIMITS.seoTitle), else
 * a shortened headline (most of its words from the headline). Google often replaces a <title> that
 * differs from the page's H1 (the headline), so the two say the same thing in the same words.
 */
export function seoTitleFollowsHeadline(headline: string, seoTitle: string): boolean {
  const head = titleWords(headline);
  const seo = titleWords(seoTitle);
  if (seo.length === 0) return false;
  if (headline.trim().length <= DRAFT_LIMITS.seoTitle) return head.join(" ") === seo.join(" ");
  const inHeadline = new Set(head);
  return seo.filter((w) => inHeadline.has(w)).length / seo.length >= SEO_TITLE_FROM_HEADLINE;
}
