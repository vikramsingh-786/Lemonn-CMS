import "server-only";
import { workerEnv } from "@/lib/env";
import { db } from "@/lib/db";
import { bigCompanies } from "./companies";
import { normalizeCompany } from "./company-name";
import { enabledFeeds, pollOfficialFeeds, type OfficialFeed } from "./official-index";
import { classifyTopics } from "./topics";
import type { DiscoveredItem, OffTopicItem, ResearchRun, SourceCoverage } from "./types";

/** How a regulator or exchange is named as a story's publisher. */
export const OFFICIAL_PUBLISHER: Record<OfficialFeed["source"], string> = {
  sebi: "SEBI",
  rbi: "RBI",
  bse: "BSE",
  nse: "NSE",
};

/** The topic an official story gets when its wording matches none (they are all on-topic). */
const DEFAULT_TOPIC: Record<OfficialFeed["source"], string> = {
  sebi: "Regulatory news",
  rbi: "Regulatory news",
  bse: "Company announcements",
  nse: "Company announcements",
};

/** The four official sources as admins see them on /settings/sources (each on unless switched off). */
export const OFFICIAL_SOURCES: readonly {
  id: string;
  source: OfficialFeed["source"];
  name: string;
  domain: string;
  note: string;
}[] = [
  {
    id: "official-sebi",
    source: "sebi",
    name: "SEBI",
    domain: "sebi.gov.in",
    note: "Official: press releases, circulars and orders. Important ones become stories.",
  },
  {
    id: "official-rbi",
    source: "rbi",
    name: "RBI",
    domain: "rbi.org.in",
    note: "Official: press releases on policy, rates and banks. Routine market operations are skipped.",
  },
  {
    id: "official-nse",
    source: "nse",
    name: "NSE",
    domain: "nseindia.com",
    note: "Official: company announcements and results of Nifty 500 companies (import the list below). Routine filings are skipped.",
  },
  {
    id: "official-bse",
    source: "bse",
    name: "BSE",
    domain: "bseindia.com",
    note: "Official: company results of Nifty 500 companies (BSE's feed carries no other announcements).",
  },
];

/** At most this many official stories per source per run (the busiest days: results season). */
const MAX_PER_SOURCE = 100;

/**
 * Routine filings and notices that are not news: a story only when the subject is none of these.
 * Exchanges: trading windows, compliance certificates, newspaper copies, share transfers, ESOP
 * allotments… RBI: daily market operations, auctions and statistics, co-operative bank penalties.
 * SEBI: orders against individuals and small entities, recovery and demand notices.
 */
const ROUTINE: Record<OfficialFeed["source"], RegExp> = {
  bse: /trading window|certificate|newspaper|publication|share transfer|loss of share|duplicate share|esop|esos|employee stock|intimation of (?:agm|egm|record date)|closure of|compliance|investor (?:complaints|meet|presentation)|analyst|earnings call|transcript|audio recording|reg(?:ulation)?\.? ?(?:7|39|40|74)\b|shareholding pattern|voting results|scrutini[sz]er|change of (?:address|registrar)|sast|disclosure under/i,
  nse: /trading window|certificate|newspaper|publication|share transfer|loss of share|duplicate share|esop|esos|employee stock|intimation of (?:agm|egm|record date)|closure of|compliance|investor (?:complaints|meet|presentation)|analyst|earnings call|transcript|audio recording|reg(?:ulation)?\.? ?(?:7|39|40|74)\b|shareholding pattern|voting results|scrutini[sz]er|change of (?:address|registrar)|sast|disclosure under/i,
  rbi: /money market operations|auction|treasury bill|t-bills?|weekly statistical|reserve money|state government securities|cut-off|underwriting|variable rate (?:repo|reverse repo)|liquidity adjustment|co-?operative bank|lending and deposit rates|directions? under section 35 ?a .*co-?operative|sale of government|conversion\/switch/i,
  sebi: /adjudication order|settlement order|order in the matter|in respect of (?:mr|ms|shri|smt)|recovery|notice of demand|summons|attachment|exemption order|revocation order|corrigendum/i,
};

/** True when an official entry is news (results, orders, deals, policy…), not a routine filing. */
export function importantAnnouncement(source: OfficialFeed["source"], subject: string): boolean {
  return !ROUTINE[source].test(subject);
}

/** The exchanges: only their big companies' filings become stories. */
const EXCHANGES = new Set<OfficialFeed["source"]>(["nse", "bse"]);

/**
 * True when an exchange filing is a big company's (Nifty 500): its NSE symbol starts the
 * attachment's file name (".../corporate/INFY_10122026.pdf"), or a big company's name is in its
 * subject as whole words ("Infosys Limited - Outcome of Board Meeting").
 */
export function isBigCompanyFiling(
  e: { subject: string; url: string },
  big: { symbols: ReadonlySet<string>; names: readonly string[] },
): boolean {
  const file = decodeURIComponent(e.url.split("?")[0]!.split("/").pop() ?? "");
  const symbol = file.match(/^([A-Za-z0-9&-]+)_/)?.[1]?.toUpperCase();
  if (symbol && big.symbols.has(symbol)) return true;
  const subject = ` ${normalizeCompany(e.subject)} `;
  return big.names.some((n) => n.length >= 3 && subject.includes(` ${n} `));
}

type Entry = {
  source: OfficialFeed["source"];
  subject: string;
  summary: string;
  url: string;
  publishedAt: Date;
};

/**
 * Official entries published inside the run's window as stories: important ones kept (topics from
 * their wording, else the source's own topic), routine ones listed as off-topic for editors to
 * check. Newest first, at most MAX_PER_SOURCE per source.
 */
export function officialItems(
  entries: readonly Entry[],
  sources: readonly OfficialFeed["source"][],
  window: ResearchRun["window"],
  /** Exchange filings must pass this (a big company's); the rest are counted as off-topic. */
  isBig: (e: Entry) => boolean = () => true,
): { items: DiscoveredItem[]; dropped: OffTopicItem[]; coverage: SourceCoverage[] } {
  const start = Date.parse(window.start);
  const end = Date.parse(window.end);
  const items: DiscoveredItem[] = [];
  const dropped: OffTopicItem[] = [];
  const coverage: SourceCoverage[] = [];
  for (const source of sources) {
    const publisher = OFFICIAL_PUBLISHER[source];
    const feed = enabledFeeds(true).find((f) => f.source === source)!;
    const c: SourceCoverage = {
      sourceId: `official-${source}`,
      name: `${publisher} (official)`,
      domain: feed.domain,
      status: "no_results",
      method: "official",
      inWindow: 0,
      offTopic: 0,
      kept: 0,
    };
    const mine = entries
      .filter((e) => e.source === source)
      .filter((e) => e.publishedAt.getTime() >= start && e.publishedAt.getTime() <= end)
      .sort((a, b) => b.publishedAt.getTime() - a.publishedAt.getTime());
    const seen = new Set<string>();
    for (const e of mine) {
      if (seen.has(e.url)) continue;
      seen.add(e.url);
      c.inWindow++;
      const publishedAt = e.publishedAt.toISOString();
      // A small company's filing: not listed for review (there are hundreds a day).
      if (EXCHANGES.has(source) && !isBig(e)) {
        c.offTopic++;
        continue;
      }
      if (!importantAnnouncement(source, e.subject)) {
        c.offTopic++;
        dropped.push({ url: e.url, title: e.subject, publisher, publishedAt });
        continue;
      }
      if (c.kept >= MAX_PER_SOURCE) continue;
      const topics = classifyTopics(e.subject, e.summary, e.url);
      items.push({
        url: e.url,
        title: e.subject,
        snippet: e.summary.slice(0, 500),
        publishedAt,
        sourceId: c.sourceId,
        publisher,
        method: "official",
        topics: topics.length > 0 ? topics : [DEFAULT_TOPIC[source]],
      });
      c.kept++;
    }
    c.status = c.kept > 0 ? "ok" : "no_results";
    coverage.push(c);
  }
  return { items, dropped: dropped.slice(0, 100 * sources.length), coverage };
}

/**
 * Discovery from the official feeds (SEBI, RBI, NSE, BSE; each unless an admin switched it off on
 * /settings/sources, and the exchanges unless OFFICIAL_FEEDS_EXCHANGES=0): the
 * feeds are read (at most every 15 minutes), and their important entries in the run's window join
 * the news sites' stories, so a filing or decision can be found before any site reports it.
 * Returns the routine entries (as off-topic). A failure only means no official stories this run.
 */
export async function discoverOfficial(run: ResearchRun): Promise<OffTopicItem[]> {
  await pollOfficialFeeds().catch((e: unknown) => console.error("official feed poll failed", e));
  const off = new Set(
    (
      await db().sourceSetting.findMany({
        where: { sourceId: { in: OFFICIAL_SOURCES.map((s) => s.id) }, enabled: false },
      })
    ).map((r) => r.sourceId),
  );
  let sources = [
    ...new Set(enabledFeeds(workerEnv().OFFICIAL_FEEDS_EXCHANGES).map((f) => f.source)),
  ].filter((source) => !off.has(`official-${source}`));
  // Exchange filings become stories only for the big companies, so without their list, none do.
  const big = sources.some((s) => EXCHANGES.has(s))
    ? await bigCompanies()
    : { symbols: new Set<string>(), names: [] };
  if (sources.some((s) => EXCHANGES.has(s)) && big.symbols.size === 0) {
    sources = sources.filter((s) => !EXCHANGES.has(s));
    run.warnings.push(
      "NSE and BSE filings skipped: import the Nifty 500 list on Sources (only big companies' filings become stories).",
    );
  }
  if (sources.length === 0) return [];
  const entries = await db().officialDocument.findMany({
    where: {
      source: { in: sources },
      publishedAt: { gte: new Date(run.window.start), lte: new Date(run.window.end) },
    },
    select: { source: true, subject: true, summary: true, url: true, publishedAt: true },
    orderBy: { publishedAt: "desc" },
    // Results season: NSE alone can file thousands a day; small companies' are dropped below.
    take: 10_000,
  });
  const { items, dropped, coverage } = officialItems(
    entries.map((e) => ({ ...e, source: e.source as OfficialFeed["source"] })),
    sources,
    run.window,
    (e) => isBigCompanyFiling(e, big),
  );
  for (const item of items)
    for (const topic of item.topics) run.topicCounts[topic] = (run.topicCounts[topic] ?? 0) + 1;
  run.items.push(...items);
  run.counts.resultsFound += coverage.reduce((n, c) => n + c.inWindow, 0);
  run.coverage.push(...coverage);
  return dropped;
}
