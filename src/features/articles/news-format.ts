/** Helpers for the CMS's news test pages (/news): pure, so they are easy to test. */

export type FaqItem = { question: string; answer: string };

/**
 * Splits an article body at its "## FAQs" section: the story (with Key takeaways) and the FAQ
 * questions with their answers (Markdown), as the website shows them (FAQs as an accordion
 * under the article). A body without an FAQ section comes back whole, with no FAQs.
 */
export function splitFaqs(body: string): { main: string; faqs: FaqItem[] } {
  const lines = body.split("\n");
  const start = lines.findIndex((l) => /^##\s+FAQs?\b/i.test(l.trim()));
  if (start < 0) return { main: body, faqs: [] };
  let end = lines.length;
  const faqs: FaqItem[] = [];
  let current: { question: string; answer: string[] } | null = null;
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i]!.trim();
    if (/^##\s/.test(l)) {
      end = i;
      break;
    }
    const q = l.match(/^###\s+(.+)$/);
    if (q) {
      if (current)
        faqs.push({ question: current.question, answer: current.answer.join("\n").trim() });
      current = { question: q[1]!.trim(), answer: [] };
    } else if (current) current.answer.push(lines[i]!);
  }
  if (current) faqs.push({ question: current.question, answer: current.answer.join("\n").trim() });
  const main = [...lines.slice(0, start), ...lines.slice(end)].join("\n").trim();
  return { main, faqs };
}

/** Reading time in whole minutes at 200 words a minute, at least 1. */
export function readMinutes(text: string): number {
  const words = text.match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
  return Math.max(1, Math.ceil(words / 200));
}

/** "just now", "5 minutes ago", "8 hours ago", "2 days ago", like the website. */
export function timeAgo(iso: string, now = Date.now()): string {
  const minutes = Math.max(0, Math.floor((now - Date.parse(iso)) / 60_000));
  const unit = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"} ago`;
  if (minutes < 1) return "just now";
  if (minutes < 60) return unit(minutes, "minute");
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return unit(hours, "hour");
  const days = Math.floor(hours / 24);
  if (days < 30) return unit(days, "day");
  const months = Math.floor(days / 30);
  return months < 12 ? unit(months, "month") : unit(Math.floor(months / 12), "year");
}
