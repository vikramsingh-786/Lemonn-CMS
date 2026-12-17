import "server-only";
import { FetchError, fetchApproved } from "@/lib/safe-fetch";
import { normalizeCompany } from "./company-name";
import { mainClaim } from "./event";
import { withoutPublisher } from "./google-news";
import type { CandidateReport, ResearchRun } from "./types";

/**
 * How much stories are trending, so verification checks the most-read news first (measured at
 * the end of ranking, for the stories it may reach) and the draft queue puts it first within each
 * tier (verified, then partially verified; stories not measured yet are measured before
 * drafting). Once per story, free (no Tavily): how many publishers Google News India shows on the
 * story in the last day, plus a bonus when it is among India's daily Google Trends searches.
 */

const GOOGLE_NEWS_SEARCH = "https://news.google.com/rss/search";
const GOOGLE_TRENDS = "https://trends.google.com/trending/rss?geo=IN";
/** One of the day's top Google searches in India: worth this many publishers. */
export const TRENDS_BONUS = 10;
/**
 * Stories measured at a time: a handful of small feeds. 4 until Dec 2026, when Google News
 * answered 429 (rate limited) to a few lookups of the 17 Dec morning run.
 */
const CONCURRENCY = 2;
/** A rate-limited lookup is asked once more after this wait. */
const RATE_LIMIT_WAIT_MS = 2_000;
const TIMEOUT_MS = 10_000;

const STOP = new Set(
  (
    "a an and the of to in on for at by with from as is are was were its it has have after over " +
    "into about says said report reports reportedly details here check what why how ltd limited"
  ).split(" "),
);

/** Generic verbs and words that say nothing about which event it is. */
const GENERIC = new Set(
  (
    "set sets fix fixes fixed announce announces announced approve approves approved issue issues " +
    "issued release releases released cancel cancels cancelled impose imposes imposed new draft " +
    "rules norms amendment directions order orders india indian bank"
  ).split(" "),
);

/**
 * The Google News query for a story. A company story: the company in quotes, so its whole day of
 * coverage counts (`"svatantra microfin"`). Any other (a regulator issues many releases a day):
 * the organisation plus the main claim's first distinctive words (`"reserve bank of india"
 * grievance redress mechanism`). Null when no organisation is known: a bare headline search would
 * match unrelated stories.
 */
export function trendQuery(
  c: Pick<CandidateReport, "headline" | "claims" | "entities" | "subject">,
) {
  // Before verification there are no claims yet: the Gemini screen's subject names the story.
  const main = mainClaim(c);
  const org = normalizeCompany(
    main?.parentName || main?.authority || c.subject?.name || c.entities[0] || "",
  );
  if (!org) return null;
  const kind = main?.authorityKind ?? c.subject?.kind;
  if (kind === "company") return `"${org}"`;
  const orgWords = new Set(org.split(" "));
  const words = (
    `${main?.claim ?? ""} ${c.headline}`.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
  ).filter(
    (w) => w.length >= 4 && !STOP.has(w) && !GENERIC.has(w) && !orgWords.has(w) && !/^\d/.test(w),
  );
  return `"${org}" ${[...new Set(words)].slice(0, 3).join(" ")}`.trim();
}

/** Distinct publishers among a Google News RSS answer's items. */
export function publishersIn(xml: string): number {
  const names = new Set<string>();
  for (const [, block] of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const source = /<source\b[^>]*>([\s\S]*?)<\/source>/i.exec(block!)?.[1]?.trim();
    const title = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(block!)?.[1] ?? "";
    const name = source || title.slice(withoutPublisher(title).length).replace(/^\s*[-–|]\s*/, "");
    if (name) names.add(name.toLowerCase());
  }
  return names.size;
}

/** Titles of India's daily trending Google searches (lower case); empty when unavailable. */
export function trendTitles(xml: string): string[] {
  return [...xml.matchAll(/<item\b[^>]*>[\s\S]*?<title\b[^>]*>([\s\S]*?)<\/title>/gi)].map((m) =>
    m[1]!
      .replace(/<!\[CDATA\[|\]\]>/g, "")
      .trim()
      .toLowerCase(),
  );
}

/** True when a trending search names the story's organisation (or the other way round). */
export function inTrends(org: string, titles: readonly string[]): boolean {
  if (org.length < 4) return false;
  return titles.some((t) => t.includes(org) || (t.length >= 6 && org.includes(t)));
}

async function feedText(url: string, host: string): Promise<string> {
  const doc = await fetchApproved(url, [host], ["xml", "text"], TIMEOUT_MS);
  return new TextDecoder().decode(doc.bytes);
}

/**
 * Measures the stories that aren't measured yet and stores it on each (`trend`); returns how many
 * were measured. Never throws: a story Google can't be asked about keeps no Google count and is
 * ordered by its own coverage.
 */
export async function measureTrending(
  run: ResearchRun,
  stories: readonly CandidateReport[],
): Promise<number> {
  const todo = stories.filter((c) => !c.trend);
  if (todo.length === 0) return 0;
  const trends = await feedText(GOOGLE_TRENDS, "trends.google.com")
    .then(trendTitles)
    .catch(() => [] as string[]);
  let failed = 0;
  for (let i = 0; i < todo.length; i += CONCURRENCY)
    await Promise.all(
      todo.slice(i, i + CONCURRENCY).map(async (c) => {
        const query = trendQuery(c);
        const org = query?.match(/^"([^"]+)"/)?.[1] ?? "";
        let publishers: number | null = null;
        if (query)
          try {
            const url = `${GOOGLE_NEWS_SEARCH}?q=${encodeURIComponent(`${query} when:1d`)}&hl=en-IN&gl=IN&ceid=IN:en`;
            const text = await feedText(url, "news.google.com").catch(async (e: unknown) => {
              if (!(e instanceof FetchError && e.kind === "rate_limit")) throw e;
              await new Promise((r) => setTimeout(r, RATE_LIMIT_WAIT_MS));
              return feedText(url, "news.google.com");
            });
            publishers = publishersIn(text);
          } catch (e) {
            failed++;
            const kind = e instanceof FetchError ? e.kind : "unavailable";
            run.errorCounts[`google-news:${kind}`] =
              (run.errorCounts[`google-news:${kind}`] ?? 0) + 1;
          }
        const trending = inTrends(org, trends);
        // Without Google's count, the story's own coverage (how many sites ran it) stands in.
        const coverage = publishers ?? 1 + c.otherReports.length;
        c.trend = {
          googlePublishers: publishers,
          googleTrends: trending,
          score: coverage + (trending ? TRENDS_BONUS : 0),
        };
      }),
    );
  if (failed > 0 && failed === todo.length) {
    const message =
      "Google News couldn't be asked how much the stories are trending; they are ordered by how many sites ran each story instead.";
    if (!run.warnings.includes(message)) run.warnings.push(message);
  }
  return todo.length;
}
