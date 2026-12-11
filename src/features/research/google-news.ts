import "server-only";
import { FetchError, fetchApproved } from "@/lib/safe-fetch";
import { parseRss } from "./official-index";

/**
 * Google News RSS for India: the business section and a markets search of the last day. Used only
 * as a trending signal in ranking (a story Google News shows gets points); never as a source of
 * stories or text. Free, no key.
 */
export const GOOGLE_NEWS_FEEDS: readonly string[] = [
  "https://news.google.com/rss/headlines/section/topic/BUSINESS?hl=en-IN&gl=IN&ceid=IN:en",
  "https://news.google.com/rss/search?q=Sensex%20OR%20Nifty%20OR%20IPO%20OR%20SEBI%20OR%20RBI%20OR%20shares%20when%3A1d&hl=en-IN&gl=IN&ceid=IN:en",
];

/** "Infosys announces buyback - Moneycontrol" → "Infosys announces buyback". */
export function withoutPublisher(title: string): string {
  return title.replace(/\s+[-–|]\s+[^-–|]{2,60}$/, "").trim();
}

/**
 * The headlines Google News shows now (publisher names removed). Empty when every feed fails;
 * `failed` says how many did, for the run's warnings.
 */
export async function googleNewsHeadlines(): Promise<{ titles: string[]; failed: number }> {
  const titles: string[] = [];
  let failed = 0;
  for (const url of GOOGLE_NEWS_FEEDS) {
    try {
      const doc = await fetchApproved(url, ["news.google.com"], ["xml", "text"], 15_000);
      for (const e of parseRss(new TextDecoder().decode(doc.bytes)))
        titles.push(withoutPublisher(e.title));
    } catch (e) {
      failed++;
      console.error("google news feed failed", url, e instanceof FetchError ? e.message : e);
    }
  }
  return { titles: [...new Set(titles)], failed };
}
