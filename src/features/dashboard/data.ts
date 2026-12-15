export type NewsSource = {
  id: string;
  name: string;
  /** Starting URL only — not a feed or extraction endpoint. Research searches this domain via Tavily; it is never crawled. */
  url: string;
  /** On by default when an admin hasn't chosen (admins choose on /settings/sources). */
  enabled: boolean;
  /** Why an editor might leave it off, shown beside the switch. */
  note?: string;
};

/** Domain used for Tavily's include_domains filter, e.g. "economictimes.indiatimes.com". */
export function sourceDomain(source: Pick<NewsSource, "url">): string {
  return new URL(source.url).hostname.replace(/^www\./, "");
}

// The eight news sites research reads (and four official sources: official-discovery.ts). Admins
// switch any on or off on /settings/sources (a choice there overrides `enabled`).
// Discovery reads a source's news sitemap and searches it with Tavily only when it has none or the
// sitemap fails (each run's source coverage says which). Regulators' and exchanges' own feeds are
// read as well (official-discovery.ts).
export const DEFAULT_SOURCES: readonly NewsSource[] = [
  {
    id: "moneycontrol",
    name: "Moneycontrol",
    url: "https://www.moneycontrol.com/",
    enabled: true,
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
  },
  { id: "cnbctv18", name: "CNBC TV18", url: "https://www.cnbctv18.com/market/", enabled: true },
  {
    id: "mint-markets",
    name: "Mint Markets",
    url: "https://www.livemint.com/market",
    enabled: true,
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
    enabled: true,
  },
  {
    id: "bloomberg-markets",
    name: "Bloomberg Markets",
    url: "https://www.bloomberg.com/markets",
    enabled: true,
    note: "Mostly global news (about 1 in 5 stories kept), and paywalled, so verification reads the official source rather than the article.",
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
