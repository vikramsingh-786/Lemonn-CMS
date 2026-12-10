/** Field limits the prompt asks for; checked by draft-checks, never auto-fixed; shown live in the article editor. */
export const DRAFT_LIMITS = {
  headline: 110,
  seoTitle: 60,
  seoDescription: 155,
  // The story, Key takeaways and FAQs together (850 until Dec 2026; five FAQs need the room).
  bodyWordsMin: 400,
  bodyWordsMax: 1000,
  /** FAQ questions the prompt asks for; fewer is flagged (advice only) for the editor to add. */
  faqsMin: 5,
  summarySentencesMax: 2,
  tagsMin: 2,
  tagsMax: 5,
} as const;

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
