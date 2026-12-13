import "server-only";
import { workerEnv } from "@/lib/env";
import { db } from "@/lib/db";
import { FetchError, fetchApproved } from "@/lib/safe-fetch";
import { decodeEntities } from "./sitemaps";

/**
 * Official feeds read into OfficialDocument: a lookup table for verification, and (their important
 * entries) stories for discovery (official-discovery.ts): SEBI and RBI, and BSE and NSE unless
 * OFFICIAL_FEEDS_EXCHANGES=0.
 */
export type OfficialFeed = {
  id: string;
  source: "sebi" | "rbi" | "bse" | "nse";
  label: string;
  url: string;
  /** The feed's host must be within this domain (safe-fetch allowlist). */
  domain: string;
  exchange: boolean;
  /** Polled at most this often (default POLL_MS). */
  pollMs?: number;
};

export const OFFICIAL_FEEDS: readonly OfficialFeed[] = [
  {
    id: "sebi",
    source: "sebi",
    label: "SEBI press releases, circulars and orders",
    url: "https://www.sebi.gov.in/sebirss.xml",
    domain: "sebi.gov.in",
    exchange: false,
  },
  {
    id: "rbi-press",
    source: "rbi",
    label: "RBI press releases",
    url: "https://rbi.org.in/pressreleases_rss.xml",
    domain: "rbi.org.in",
    exchange: false,
  },
  {
    id: "bse-results",
    source: "bse",
    label: "BSE financial results",
    url: "https://www.bseindia.com/Data/XML/FinancialResultsFeed.aspx",
    domain: "bseindia.com",
    exchange: true,
  },
  {
    id: "nse-announcements",
    source: "nse",
    label: "NSE corporate announcements",
    url: "https://nsearchives.nseindia.com/content/RSS/Online_announcements.xml",
    // Holds only the latest ~185 entries, mostly mutual-fund NAV notices (11 Dec 2026, 8 am: 1 of
    // 185 was a company filing), so in busy hours a filing scrolls off within minutes: read on
    // every tick (5 min) instead of every 15.
    pollMs: 4 * 60_000,
    domain: "nseindia.com",
    exchange: true,
  },
  {
    id: "nse-results",
    source: "nse",
    label: "NSE financial results",
    url: "https://nsearchives.nseindia.com/content/RSS/Financial_Results.xml",
    domain: "nseindia.com",
    exchange: true,
  },
];

/** A feed is polled at most this often, however often the cron tick runs. */
export const POLL_MS = 15 * 60_000;
/**
 * Entries (and their cached document text) are kept this long. Verification only looks up entries
 * from 3 days before to 1 day after a story (INDEX_BEFORE_MS / INDEX_AFTER_MS in verify.ts), and
 * stories are at most a day old, so an entry is never read after about 5 days; 10 leaves room for
 * late runs and weekends while keeping the cached PDF text (up to 500 KB each) from piling up.
 */
export const KEEP_DAYS = 10;

export function enabledFeeds(exchanges: boolean): OfficialFeed[] {
  return OFFICIAL_FEEDS.filter((f) => exchanges || !f.exchange);
}

export type FeedEntry = {
  externalId: string;
  title: string;
  link: string;
  summary: string;
  publishedAt: string;
  /** The feed gave a day but no time (SEBI): publishedAt is that day's midnight, India time. */
  dateOnly?: boolean;
};

function tag(block: string, name: string): string {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, "i"));
  return m ? m[1]!.replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, "$1") : "";
}

/** Tags removed, entities decoded (twice: some feeds double-encode), whitespace collapsed. */
const plain = (s: string) =>
  decodeEntities(decodeEntities(s.replace(/<[^>]+>/g, " ")))
    .replace(/\s+/g, " ")
    .trim();

/**
 * A feed date as ISO. Indian feeds often omit the zone (RBI: "Wed, 02 Dec 2026 19:55:00"), so a
 * date without one, or marked IST, is read as India time (+05:30). Null when unreadable.
 */
export function feedDate(raw: string): string | null {
  let s = raw.trim();
  // A real year is required: V8 reads "not a date +0530" as the year 530.
  if (!/\b(?:19|20)\d{2}\b/.test(s)) return null;
  // SEBI: "26 Oct, 2026 +0530" (a comma, no time), which Date.parse can't read: every SEBI entry
  // was skipped (0 SEBI stories on 11 Dec 2026). Read as midnight India time.
  s = s.replace(/^(\d{1,2} [A-Za-z]{3,9}),? ((?:19|20)\d{2})\b/, "$1 $2");
  if (/^\d{1,2} [A-Za-z]{3,9} \d{4}(?:\s|$)/.test(s) && !/\d{1,2}:\d{2}/.test(s))
    s = s.replace(/^(\d{1,2} [A-Za-z]{3,9} \d{4})/, "$1 00:00");
  if (/^\d{4}-\d{2}-\d{2}T[\d:.]+$/.test(s)) s += "+05:30";
  else if (/\bIST$/i.test(s)) s = s.replace(/\s*IST$/i, " +0530");
  else if (!/(?:GMT|UTC|Z|[+-]\d{2}:?\d{2})$/i.test(s)) s += " +0530";
  const ms = Date.parse(s);
  if (Number.isNaN(ms)) return null;
  const year = new Date(ms).getUTCFullYear();
  return year >= 1990 && year <= 2100 ? new Date(ms).toISOString() : null;
}

/** RSS 2.0 items with a title, an https link and a readable date; others are skipped. */
export function parseRss(xml: string): FeedEntry[] {
  const entries: FeedEntry[] = [];
  for (const [, block] of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const title = plain(tag(block!, "title"));
    const link = plain(tag(block!, "link"));
    const rawDate = plain(tag(block!, "pubDate"));
    const publishedAt = feedDate(rawDate);
    if (!title || !/^https:\/\//i.test(link) || !publishedAt) continue;
    entries.push({
      externalId: plain(tag(block!, "guid")) || link,
      title,
      link,
      summary: plain(tag(block!, "description")).slice(0, 2000),
      publishedAt,
      ...(!/\d{1,2}:\d{2}/.test(rawDate) && { dateOnly: true }),
    });
  }
  return entries;
}

/**
 * When a date-only entry counts as published: when we first saw it, within its own day. Midnight
 * put SEBI's entries outside the morning run's 24-hour window (yesterday's at midnight is more than
 * 24 hours before 8:30, and today's aren't out yet), so no SEBI story ever reached that run.
 */
export function entryTime(e: Pick<FeedEntry, "publishedAt" | "dateOnly">, now: number): Date {
  const midnight = Date.parse(e.publishedAt);
  if (!e.dateOnly) return new Date(midnight);
  const endOfDay = midnight + 24 * 3_600_000 - 60_000;
  return new Date(Math.min(Math.max(now, midnight), endOfDay));
}

/** Saves a feed's entries; an entry already saved (same source and id) is skipped. New count. */
export async function saveEntries(
  feed: OfficialFeed,
  entries: readonly FeedEntry[],
  now = Date.now(),
) {
  if (entries.length === 0) return 0;
  const { count } = await db().officialDocument.createMany({
    data: entries.map((e) => ({
      source: feed.source,
      feed: feed.id,
      externalId: e.externalId.slice(0, 1000),
      subject: e.title.slice(0, 1000),
      summary: e.summary,
      url: e.link,
      publishedAt: entryTime(e, now),
    })),
    skipDuplicates: true,
  });
  return count;
}

export type PollResult =
  | { feed: string; status: "ok"; added: number }
  | { feed: string; status: "failed"; message: string };

/**
 * Polls every enabled feed not polled in the last POLL_MS (or all with `force`), saves new
 * entries and forgets entries older than KEEP_DAYS. A failing feed never stops the others; its
 * error is kept in OfficialFeedState for the admin page.
 */
export async function pollOfficialFeeds({ now = Date.now(), force = false } = {}): Promise<
  PollResult[]
> {
  const feeds = enabledFeeds(workerEnv().OFFICIAL_FEEDS_EXCHANGES);
  const states = new Map((await db().officialFeedState.findMany()).map((s) => [s.feed, s]));
  const results: PollResult[] = [];
  for (const feed of feeds) {
    const last = states.get(feed.id)?.lastPolledAt.getTime();
    if (!force && last !== undefined && now - last < (feed.pollMs ?? POLL_MS)) continue;
    // Recorded before fetching, so a second tick meanwhile skips this feed.
    await db().officialFeedState.upsert({
      where: { feed: feed.id },
      create: { feed: feed.id, lastPolledAt: new Date(now) },
      update: { lastPolledAt: new Date(now) },
    });
    try {
      const doc = await fetchApproved(feed.url, [feed.domain], ["xml", "text"]);
      const added = await saveEntries(feed, parseRss(new TextDecoder().decode(doc.bytes)), now);
      await db().officialFeedState.update({
        where: { feed: feed.id },
        data: { lastSuccessAt: new Date(now), lastError: null, lastAdded: added },
      });
      results.push({ feed: feed.id, status: "ok", added });
    } catch (e) {
      const message = e instanceof FetchError ? e.message : "poll failed";
      console.error("official feed poll failed", feed.id, e);
      await db()
        .officialFeedState.update({ where: { feed: feed.id }, data: { lastError: message } })
        .catch(() => {});
      results.push({ feed: feed.id, status: "failed", message });
    }
  }
  await db().officialDocument.deleteMany({
    where: { publishedAt: { lt: new Date(now - KEEP_DAYS * 24 * 3_600_000) } },
  });
  return results;
}

export type FeedStatus = {
  id: string;
  source: OfficialFeed["source"];
  label: string;
  lastPolledAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  /** Entries saved from this feed, published in the last 24 hours. */
  lastDay: number;
};

/**
 * Each feed's last read, for the Sources page: a feed that keeps failing, or reads fine but saves
 * nothing for days, shows here instead of only as fewer stories.
 */
export async function officialFeedStatus(now = Date.now()): Promise<FeedStatus[]> {
  const [states, counts] = await Promise.all([
    db().officialFeedState.findMany(),
    db().officialDocument.groupBy({
      by: ["feed"],
      where: { publishedAt: { gte: new Date(now - 24 * 3_600_000) } },
      _count: { _all: true },
    }),
  ]);
  const state = new Map(states.map((x) => [x.feed, x]));
  const count = new Map(counts.map((c) => [c.feed, c._count._all]));
  return OFFICIAL_FEEDS.map((f) => {
    const st = state.get(f.id);
    return {
      id: f.id,
      source: f.source,
      label: f.label,
      lastPolledAt: st?.lastPolledAt.toISOString() ?? null,
      lastSuccessAt: st?.lastSuccessAt?.toISOString() ?? null,
      lastError: st?.lastError ?? null,
      lastDay: count.get(f.id) ?? 0,
    };
  });
}

/**
 * Saved entries from `sources` published in [from, to] whose subject contains every word in
 * `words` (case-insensitive), newest first. Verification's lookup before any web search.
 */
export async function findOfficialDocuments(q: {
  sources: readonly OfficialFeed["source"][];
  from: Date;
  to: Date;
  words?: readonly string[];
  limit?: number;
  /** Only the entry with this link (an official story's own document). */
  url?: string;
}) {
  return db().officialDocument.findMany({
    where: {
      source: { in: [...q.sources] },
      ...(q.url !== undefined && { url: q.url }),
      publishedAt: { gte: q.from, lte: q.to },
      AND: (q.words ?? []).map((w) => ({ subject: { contains: w, mode: "insensitive" as const } })),
    },
    orderBy: { publishedAt: "desc" },
    take: q.limit ?? 10,
  });
}

/** Saves a document's extracted text on its index entry, so later runs don't download it again. */
export async function cacheDocumentText(id: string, text: string): Promise<void> {
  await db().officialDocument.update({
    where: { id },
    data: { text: text.slice(0, 500_000), textStatus: text.length >= 50 ? "read" : "unreadable" },
  });
}
