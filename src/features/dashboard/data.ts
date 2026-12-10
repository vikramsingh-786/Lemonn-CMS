export type NewsSource = {
  id: string;
  name: string;
  /** Starting URL only — not a feed or extraction endpoint. Research searches this domain via Tavily; it is never crawled. */
  url: string;
  /** On by default when an admin hasn't chosen (admins choose on /admin/sources). */
  enabled: boolean;
  /** Why an editor might leave it off, shown beside the switch. */
  note?: string;
  /**
   * It has a news sitemap, but the publisher refuses our server (403 from Vercel's data-centre
   * IPs), so discovery falls back to a paid Tavily search every run. Shown as "Paid search".
   */
  sitemapBlocked?: true;
};

/** Domain used for Tavily's include_domains filter, e.g. "economictimes.indiatimes.com". */
export function sourceDomain(source: Pick<NewsSource, "url">): string {
  return new URL(source.url).hostname.replace(/^www\./, "");
}

// Admins switch any source on or off on /admin/sources (a choice there overrides `enabled`). "Paid
// search" marks the ones discovery reaches through Tavily (no sitemap, or a sitemap that refuses
// our server). Regulators' and exchanges' own feeds are read as well (official-discovery.ts).
export const DEFAULT_SOURCES: readonly NewsSource[] = [
  {
    id: "moneycontrol",
    name: "Moneycontrol",
    url: "https://www.moneycontrol.com/",
    enabled: true,
    sitemapBlocked: true,
    note: "Its news sitemap refuses our server (403), so every run spends a paid Tavily search on it.",
  },
  {
    id: "et-markets",
    name: "Economic Times Markets",
    url: "https://economictimes.indiatimes.com/markets",
    enabled: true,
  },
  {
    id: "bs-markets",
    name: "Business Standard Markets",
    url: "https://www.business-standard.com/markets",
    enabled: true,
    sitemapBlocked: true,
    note: "Its news sitemap refuses our server (403), so every run spends a paid Tavily search on it.",
  },
  { id: "cnbctv18", name: "CNBC TV18", url: "https://www.cnbctv18.com/market/", enabled: true },
  {
    id: "mint-markets",
    name: "Mint Markets",
    url: "https://www.livemint.com/market",
    enabled: true,
  },
  {
    id: "reuters-markets",
    name: "Reuters Markets",
    url: "https://www.reuters.com/markets/",
    enabled: false,
    note: "Off by default: no news sitemap, so every run spends a paid Tavily search on it for about 20 results, mostly global news (5 of 20 kept on 10 Dec 2026).",
  },
  {
    id: "bloomberg-markets",
    name: "Bloomberg Markets",
    url: "https://www.bloomberg.com/markets",
    enabled: false,
    note: "Off by default: global news, so most stories are off-topic (218 of 266 on 10 Dec 2026), and it is paywalled, so verification can't read its articles.",
  },
  {
    id: "fe-markets",
    name: "Financial Express Markets",
    url: "https://www.financialexpress.com/market/",
    enabled: true,
  },
  {
    id: "business-today",
    name: "Business Today",
    url: "https://www.businesstoday.in/markets",
    enabled: false,
    note: "Off by default: a free news sitemap; turn it on for more company and markets stories.",
  },
  {
    id: "zee-business",
    name: "Zee Business",
    url: "https://www.zeebiz.com/markets",
    enabled: false,
    note: "Off by default: a free news sitemap with stock news for retail investors; turn it on for more.",
  },
];

export type ResearchStatus = "idle" | "running" | "done" | "error" | "cancelled";

export const RESEARCH_STATUS_LABEL: Record<ResearchStatus, string> = {
  idle: "Not Started",
  running: "Researching…",
  done: "Completed",
  error: "Failed",
  cancelled: "Cancelled",
};
