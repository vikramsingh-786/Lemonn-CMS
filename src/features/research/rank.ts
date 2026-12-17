import "server-only";
import { FetchError } from "@/lib/safe-fetch";
import { freshSince, isFresh } from "./freshness";
import { SCREEN_BATCH_SIZE, screenBatch, type ScreenVerdict } from "./gemini";
import { GOOGLE_NEWS_FEEDS, googleNewsHeadlines } from "./google-news";
import { measureTrending } from "./trending";
import { normalizeCompany } from "./company-name";
import { RANK_CONFIG as C } from "./rank-config";
import { passIdFor } from "./operations";
import { dropSeen, findSeen } from "./seen-stories";
import type { CandidateReport, DiscoveredItem, ExcludedItem, ResearchRun } from "./types";

type DatedItem = DiscoveredItem & { publishedAt: string; canonical: string };

/** A duplicate cluster: lead report first. */
export type Cluster = { lead: DatedItem; others: DatedItem[]; words: Set<string>[] };

/** Rules-ranked candidate before (optional) Gemini screening. */
export type RankedCandidate = { candidate: CandidateReport; snippet: string };

/** Lowercase host without www, no fragment/tracking params/trailing slash. Duplicate key only. */
export function canonicalUrl(raw: string): string {
  const url = new URL(raw);
  url.hostname = url.hostname.toLowerCase().replace(/^www\./, "");
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (key.toLowerCase().startsWith("utm_") || C.trackingParams.has(key.toLowerCase())) {
      url.searchParams.delete(key);
    }
  }
  url.pathname = url.pathname.replace(/\/+$/, "") || "/";
  return url.toString().replace(/\/$/, "");
}

/** Meaningful lower-cased headline words; "1,219" and "1219" compare equal, "₹"/"rs" ignored. */
function headlineWords(title: string): Set<string> {
  const words = title
    .toLowerCase()
    .replace(/(\d),(?=\d)/g, "$1")
    .match(/[\p{L}\p{N}]+(?:\.\d+)?/gu);
  return new Set((words ?? []).filter((w) => w.length > 1 && w !== "rs" && !C.stopWords.has(w)));
}

/**
 * The company a headline leads with: its first run of non-generic words, up to 4
 * ("Buzzing Stocks: Jupiter Wagons gains…" → jupiter wagons; "Trent Q2 Results…" → trent).
 */
function companyName(title: string): string[] {
  const name: string[] = [];
  for (const w of title.toLowerCase().match(/[\p{L}]+/gu) ?? []) {
    const generic =
      w.length < 2 ||
      C.stopWords.has(w) ||
      C.notCompanyWords.has(w) ||
      C.sameEvent.some((event) => event.test(w));
    if (generic) {
      if (name.length > 0) break;
      continue;
    }
    name.push(w);
    if (name.length === 4) break;
  }
  return name;
}

/** One name starts the other: "trent" ~ "trent", "equitas sfb" ~ "equitas sfb md ceo". */
function sameCompany(a: string[], b: string[]): boolean {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length > 0 && short.every((w, i) => long[i] === w);
}

/** Same company and the same kind of event: one story told in different words. */
function sameEvent(a: DatedItem, b: DatedItem): boolean {
  const [nameA, nameB] = [companyName(a.title), companyName(b.title)];
  const { regulator, pattern } = C.ruleChange;
  if (
    nameA[0] !== undefined &&
    nameA[0] === nameB[0] &&
    regulator.test(nameA[0]) &&
    pattern.test(a.title) &&
    pattern.test(b.title)
  )
    return true;
  return (
    sameCompany(nameA, nameB) &&
    C.sameEvent.some((event) => event.test(a.title) && event.test(b.title))
  );
}

/** Exchange filings whose subject says little of the event ("Outcome of Board Meeting"). */
const GENERIC_FILING =
  /outcome of (?:the )?board meeting|board meeting|press release|media release|investor presentation|intimation|disclosure|announcement|update/i;

/**
 * The company an exchange filing is from: its subject's part before " - " or ":" ("Infosys
 * Limited - Outcome of Board Meeting" → "infosys"). Null for news reports and other feeds.
 */
function filingCompany(item: DatedItem): string | null {
  if (item.method !== "official" || (item.publisher !== "NSE" && item.publisher !== "BSE"))
    return null;
  const head = item.title.split(/\s[-–:|]\s/)[0] ?? "";
  const name = normalizeCompany(head);
  return name.length >= 3 && name.split(" ").length <= 6 ? name : null;
}

/**
 * An exchange filing and a news report of it: the report names the filing's company, and both
 * are the same kind of event (results, order, dividend…) or the filing's subject is a generic one
 * ("Outcome of Board Meeting"). Their headlines rarely share words, so they would otherwise be
 * two stories, verified twice.
 */
export function sameFiling(a: DatedItem, b: DatedItem): boolean {
  const [filing, report] = a.method === "official" ? [a, b] : [b, a];
  if (report.method === "official") return false;
  const company = filingCompany(filing);
  if (!company || !` ${normalizeCompany(report.title)} `.includes(` ${company} `)) return false;
  return (
    GENERIC_FILING.test(filing.title) ||
    C.sameEvent.some((event) => event.test(filing.title) && event.test(report.title))
  );
}

function jaccard(a: Set<string>, b: Set<string>): number {
  let shared = 0;
  for (const w of a) if (b.has(w)) shared++;
  const union = a.size + b.size - shared;
  return union === 0 ? 0 : shared / union;
}

function exclude(
  item: DiscoveredItem,
  reason: ExcludedItem["reason"],
  detail: string,
): ExcludedItem {
  return { url: item.url, title: item.title, publisher: item.publisher, reason, detail };
}

/** Step 4a: normalise, drop undated/out-of-window/non-article items, merge duplicates. */
export function clean(items: readonly DiscoveredItem[], window: ResearchRun["window"]) {
  const start = Date.parse(window.start);
  const end = Date.parse(window.end);
  const excluded: ExcludedItem[] = [];
  const kept: DatedItem[] = [];

  for (const raw of items) {
    const item = { ...raw, title: raw.title.replace(/\s+/g, " ").trim() };
    if (!item.publishedAt) {
      excluded.push(exclude(item, "timestamp_unverified", "No publication time from the source"));
      continue;
    }
    const t = Date.parse(item.publishedAt);
    if (Number.isNaN(t)) {
      excluded.push(exclude(item, "timestamp_unverified", "Unreadable publication time"));
      continue;
    }
    if (t > end + C.futureToleranceMs) {
      excluded.push(exclude(item, "future_dated", `Dated ${item.publishedAt}, after the run`));
      continue;
    }
    if (t < start || t > end) {
      excluded.push(exclude(item, "out_of_window", "Published outside the last 24 hours"));
      continue;
    }
    const path = new URL(item.url).pathname;
    // An official announcement is often a PDF: it is the story itself, not a file beside one.
    if (
      item.method !== "official" &&
      (C.nonArticle.path.test(path) || C.nonArticle.title.test(item.title))
    ) {
      excluded.push(exclude(item, "not_an_article", "File, live price or company profile page"));
      continue;
    }
    // A live blog is a running feed of many items: no single event to verify or write up.
    if (C.liveBlog.title.test(item.title) || C.liveBlog.path.test(path)) {
      excluded.push(exclude(item, "not_an_article", "Live blog"));
      continue;
    }
    kept.push({
      ...item,
      publishedAt: new Date(t).toISOString(),
      canonical: canonicalUrl(item.url),
    });
  }

  // Earliest first: the first report of each cluster becomes its lead.
  kept.sort((a, b) => a.publishedAt.localeCompare(b.publishedAt));
  // ponytail: O(n²) headline comparison; fine for ≤1,400 items per run (7 sources × 200), use MinHash if runs grow.
  const clusters: Cluster[] = [];
  let duplicatesRemoved = 0;
  for (const item of kept) {
    const words = headlineWords(item.title);
    const t = Date.parse(item.publishedAt);
    const match = clusters.find((c) =>
      [c.lead, ...c.others].some(
        (member, i) =>
          member.canonical === item.canonical ||
          (Math.abs(Date.parse(member.publishedAt) - t) <= C.duplicateWindowMs &&
            (jaccard(c.words[i]!, words) >= C.duplicateJaccard ||
              sameEvent(member, item) ||
              sameFiling(member, item))),
      ),
    );
    if (match) {
      duplicatesRemoved++;
      // Same URL found twice (e.g. sitemap + Tavily) adds nothing new.
      if (![match.lead, ...match.others].some((m) => m.canonical === item.canonical)) {
        match.others.push(item);
        match.words.push(words);
      }
    } else {
      clusters.push({ lead: item, others: [], words: [words] });
    }
  }
  // A filing that news sites also reported leads with the earliest report: its headline says what
  // happened ("announces buyback", not "Outcome of Board Meeting"), for the screen and the draft.
  // The filing stays a member, and verification finds it in the official index.
  for (const c of clusters) {
    const i =
      c.lead.method === "official" ? c.others.findIndex((o) => o.method !== "official") : -1;
    if (i < 0) continue;
    const report = c.others[i]!;
    c.others[i] = c.lead;
    c.lead = report;
    [c.words[0], c.words[i + 1]] = [c.words[i + 1]!, c.words[0]!];
  }
  return { clusters, excluded, duplicatesRemoved };
}

/** Step 4b: deterministic rule score with a reason per contribution. */
function scoreCluster(
  cluster: Cluster,
  windowEnd: number,
  freshFrom: number | undefined,
): { score: number; reasons: string[] } {
  const { lead } = cluster;
  const reasons: string[] = [];
  let score = 0;
  const add = (points: number, reason: string) => {
    if (points === 0) return;
    score += points;
    reasons.push(reason.replace("{p}", points > 0 ? `+${points}` : `−${-points}`));
  };

  const ageHours = (windowEnd - Date.parse(lead.publishedAt)) / 3_600_000;
  const age = `${Math.max(0, Math.round(ageHours))}h old`;
  if (freshFrom !== undefined && Date.parse(lead.publishedAt) < freshFrom)
    add(C.olderThanLastRun, `recency {p} (${age}, before the previous run)`);
  else {
    const recency = C.recency.find(([maxHours]) => ageHours <= maxHours);
    if (recency) add(recency[1], `recency {p} (${age})`);
  }

  const publishers = new Set([lead, ...cluster.others].map((i) => i.publisher)).size;
  add(
    Math.min(C.coverageMax, (publishers - 1) * C.coveragePerPublisher),
    `${publishers} publishers {p}`,
  );

  const topics = clusterTopics(cluster);
  const best = Math.max(0, ...topics.map((t) => C.topicPoints[t] ?? 0));
  const bestTopic = topics.find((t) => (C.topicPoints[t] ?? 0) === best);
  if (bestTopic) add(best, `topic {p} (${bestTopic})`);

  const path = new URL(lead.url).pathname;
  const noiseHits = C.noise.filter(
    (n) => n.pattern.test(lead.title) || ("path" in n && n.path.test(path)),
  );
  // Tips, explainers, previews, questions and opinion that mention results/dividends etc. are
  // not the official announcement, so they earn no announcement bonus.
  const { pattern, leadership, regulatorAction } = C.announcement;
  if (
    noiseHits.length === 0 &&
    [pattern, leadership, regulatorAction].some((p) => p.test(lead.title))
  )
    add(C.announcement.points, "announcement {p}");
  for (const noise of noiseHits) add(noise.points, `${noise.label} {p}`);
  return { score, reasons };
}

function clusterTopics(cluster: Cluster): string[] {
  return [...new Set([cluster.lead, ...cluster.others].flatMap((i) => i.topics))];
}

/** Ranked order: highest score first, ties → newer first. */
export function byRank(a: CandidateReport, b: CandidateReport): number {
  return b.score - a.score || (b.publishedAt ?? "").localeCompare(a.publishedAt ?? "");
}

/**
 * The run's order (freshness.ts): the stories since about the previous run first, by rank; then
 * the older ones, the latest first. `since` undefined: byRank.
 */
export function byFreshRank(since: number | undefined) {
  return (a: CandidateReport, b: CandidateReport): number => {
    const fa = isFresh(a.publishedAt, since);
    const fb = isFresh(b.publishedAt, since);
    if (fa !== fb) return fa ? -1 : 1;
    return fa
      ? byRank(a, b)
      : (b.publishedAt ?? "").localeCompare(a.publishedAt ?? "") || byRank(a, b);
  };
}

/** Builds rules-only candidates (unranked numbering) from cleaned clusters. */
export function scoreClusters(
  clusters: readonly Cluster[],
  window: ResearchRun["window"],
): RankedCandidate[] {
  const end = Date.parse(window.end);
  const since = freshSince({ window });
  return clusters.map((cluster, i) => {
    const { lead, others } = cluster;
    const { score, reasons } = scoreCluster(cluster, end, since);
    return {
      snippet: lead.snippet,
      candidate: {
        id: `c${i + 1}`,
        rank: 0,
        headline: lead.title,
        url: lead.url,
        publisher: lead.publisher,
        publishedAt: lead.publishedAt,
        otherReports: others.map((o) => ({
          url: o.url,
          title: o.title,
          publisher: o.publisher,
          publishedAt: o.publishedAt,
        })),
        status: "queued",
        statusReason: "Queued for claim verification (Step 5, not built yet).",
        primaryEvidenceFound: false,
        claims: [],
        claimCounts: {
          verified: 0,
          partially_verified: 0,
          conflicting_evidence: 0,
          unverified: 0,
          verification_failed: 0,
        },
        evidence: [],
        evidenceSearchFailures: 0,
        draftId: null,
        score,
        rankReasons: reasons,
        topics: clusterTopics(cluster),
        screenedBy: "rules",
        entities: [],
        officialSources: [],
        independentSources: 0,
        verificationScore: null,
        verificationScoreReasons: [],
      },
    };
  });
}

/**
 * Stories whose trending is measured before verification: the ones it may reach (the top 12, and
 * up to 18 more if it extends). The rest are measured only if drafting needs them.
 */
export const TREND_BEFORE_VERIFY = 30;

/**
 * Step 4c: each lead publisher keeps its best `cap` candidates by rank (ties → newer), so a busy
 * source can't crowd out the rest: a wider cap before the Gemini screen, perSourceCap after it.
 */
export function capPerSource(
  ranked: readonly RankedCandidate[],
  cap: number,
  order: (a: CandidateReport, b: CandidateReport) => number = byRank,
): { kept: RankedCandidate[]; dropped: number } {
  const perSource = new Map<string, number>();
  const kept: RankedCandidate[] = [];
  for (const r of [...ranked].sort((a, b) => order(a.candidate, b.candidate))) {
    const n = (perSource.get(r.candidate.publisher) ?? 0) + 1;
    perSource.set(r.candidate.publisher, n);
    if (n <= cap) kept.push(r);
  }
  return { kept, dropped: ranked.length - kept.length };
}

/**
 * Points for stories Google News shows now (its Indian business headlines and markets search):
 * a candidate whose headline, or another report's, shares most of its words with one of
 * `googleTitles`. What readers are searching for ranks higher. Returns how many got them.
 */
export function addTrending(ranked: readonly RankedCandidate[], googleTitles: readonly string[]) {
  const google = googleTitles.map(headlineWords).filter((w) => w.size >= 3);
  const { points, minOverlap } = C.googleNews;
  let trending = 0;
  for (const { candidate: c } of ranked) {
    const titles = [c.headline, ...c.otherReports.map((r) => r.title)].map(headlineWords);
    const hit = titles.some((t) =>
      google.some((g) => {
        let shared = 0;
        for (const w of t) if (g.has(w)) shared++;
        return shared >= 3 && shared / Math.min(t.size, g.size) >= minOverlap;
      }),
    );
    if (!hit) continue;
    c.score += points;
    c.rankReasons.push(`trending on Google News +${points}`);
    trending++;
  }
  return trending;
}

export type GeminiConfig = { apiKey: string | undefined; model: string };

const MAX_GEMINI_CALLS = 6;
/** Stories screened per run: one Gemini call kept back for a retry after a crash. */
const screenLimit = () => (MAX_GEMINI_CALLS - 1) * SCREEN_BATCH_SIZE;

const SEEN_AT = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

/** Step 4 on a run: clean → rules score → Gemini screen (if available) → ranked candidates. */
export async function rankRun(run: ResearchRun, gemini: GeminiConfig): Promise<void> {
  run.stage = "ranking";
  run.currentStep = "rank";
  run.stageDetail = "Cleaning and de-duplicating stories";
  const cleanStarted = Date.now();
  const { clusters, excluded, duplicatesRemoved } = clean(run.items, run.window);
  run.excluded.push(...excluded);
  run.counts.excludedUndated = excluded.filter((e) => e.reason === "timestamp_unverified").length;
  run.counts.excludedStale = excluded.filter(
    (e) => e.reason === "out_of_window" || e.reason === "future_dated",
  ).length;
  run.counts.duplicatesRemoved = duplicatesRemoved;
  run.timings.push({ stage: "clean", ms: Date.now() - cleanStarted });

  // Stories an earlier run already verified are skipped: no second verification or draft.
  let fresh = clusters;
  try {
    const items = clusters.flatMap((c) => [c.lead, ...c.others]);
    const seen = await findSeen(
      run.runId,
      items.map((i) => i.canonical),
      items.map((i) => i.title),
    );
    const split = dropSeen(clusters, seen);
    fresh = split.fresh;
    for (const { cluster, seen: s } of split.dropped)
      run.excluded.push(
        exclude(
          cluster.lead,
          "seen_earlier",
          `Handled in an earlier run on ${SEEN_AT.format(s.seenAt)} IST (${s.status.replace(/_/g, " ")}).`,
        ),
      );
    run.counts.seenEarlier = split.dropped.length;
  } catch (e) {
    console.error("seen-stories check failed", run.runId, e);
    run.warnings.push(
      "Couldn't check which stories earlier runs handled; every story was ranked, so some may repeat.",
    );
  }

  const rankStarted = Date.now();
  const scored = scoreClusters(fresh, run.window);
  // What Google News shows now: those stories rank higher (before each publisher's cap).
  const google = await googleNewsHeadlines().catch(() => ({
    titles: [],
    failed: GOOGLE_NEWS_FEEDS.length,
  }));
  if (google.failed === GOOGLE_NEWS_FEEDS.length)
    run.warnings.push("Google News couldn't be read, so no story got trending points this run.");
  run.counts.trendingOnGoogle = addTrending(scored, google.titles);
  // Gemini screens first and each publisher's cap comes after: until Dec 2026 the cap of 20 came
  // first, so the places of the stories Gemini then rejected stayed empty while the publisher's
  // 21st story was never seen (14 Dec 2026: 75 stories cut unscreened). Screened: each publisher's
  // best screenPerSource, at most screenLimit() stories in all.
  // The run's order: the stories since about the previous run first (freshness.ts), so they are
  // the ones screened, kept by each publisher's cap and verified first.
  const order = byFreshRank(freshSince(run));
  let ranked = capPerSource(scored, C.screenPerSource, order)
    .kept.sort((a, b) => order(a.candidate, b.candidate))
    .slice(0, screenLimit());
  const notScreened = scored.length - ranked.length;

  if (!gemini.apiKey) {
    run.warnings.push(
      "AI relevance screen unavailable (GEMINI_API_KEY not set); ranked with rules only.",
    );
  } else if (ranked.length > 0) {
    run.stageDetail = `Screening ${ranked.length} candidates with Gemini`;
    const verdicts = new Map<string, ScreenVerdict>();
    const batches: RankedCandidate[][] = [];
    for (let i = 0; i < ranked.length; i += SCREEN_BATCH_SIZE) {
      batches.push(ranked.slice(i, i + SCREEN_BATCH_SIZE));
    }
    let failed = 0;
    const errors = new Set<string>();
    for (const batch of batches) {
      try {
        const results = await screenBatch(
          batch.map(({ candidate, snippet }) => ({
            id: candidate.id,
            headline: candidate.headline,
            publisher: candidate.publisher,
            snippet,
            topics: candidate.topics,
          })),
          {
            apiKey: gemini.apiKey,
            model: gemini.model,
            spendCall: () => void run.counts.aiCallsUsed++,
            // At most MAX_GEMINI_CALLS for the whole run, crashes and resumes included.
            ledger: {
              runId: run.runId,
              stage: "rank",
              passId: await passIdFor(run, "rank"),
              limits: { gemini: MAX_GEMINI_CALLS },
              perRun: true,
            },
          },
        );
        const ids = new Set(batch.map((b) => b.candidate.id));
        for (const v of results) if (ids.has(v.id)) verdicts.set(v.id, v); // unknown ids ignored
      } catch (e) {
        failed++;
        const kind = e instanceof FetchError ? e.kind : "unavailable";
        run.errorCounts[`gemini:${kind}`] = (run.errorCounts[`gemini:${kind}`] ?? 0) + 1;
        errors.add(e instanceof FetchError ? e.message : "Gemini request failed");
      }
    }
    if (failed === batches.length) {
      run.warnings.push(
        `AI relevance screen unavailable (${[...errors].join("; ")}); ranked with rules only.`,
      );
    } else if (failed > 0) {
      run.warnings.push(
        `${failed} of ${batches.length} screening batches failed (${[...errors].join("; ")}); those candidates are ranked with rules only.`,
      );
    }

    const g = C.gemini;
    ranked = ranked.filter(({ candidate: c }) => {
      const v = verdicts.get(c.id);
      if (!v) return true;
      if (!v.relevant || !v.newsworthy) {
        run.excluded.push({
          url: c.url,
          title: c.headline,
          publisher: c.publisher,
          reason: "irrelevant",
          detail: `Gemini: ${v.reason}`,
        });
        return false;
      }
      // "Verifiable" adds no points: it says whether the story can be checked, not how important it
      // is (a flat +4 put routine filings above bigger news). Verification order still uses it.
      c.score += g.impact[v.impact];
      c.rankReasons.push(`Gemini impact ${v.impact} +${g.impact[v.impact]}`);
      if (v.verifiable) c.rankReasons.push("Gemini: verifiable (checked first)");
      c.rankReasons.push(`Gemini: ${v.reason}`);
      c.screenedBy = "rules+gemini";
      c.verifiable = v.verifiable;
      if (v.subject?.trim()) c.subject = { name: v.subject.trim(), kind: v.subjectKind ?? "other" };
      return true;
    });
  }

  const capped = capPerSource(ranked, C.perSourceCap, order);
  run.counts.belowSourceCap = notScreened + capped.dropped;
  run.candidates = capped.kept.map((r) => r.candidate).sort(order);
  run.candidates.forEach((c, i) => (c.rank = i + 1));
  run.counts.uniqueCandidates = run.candidates.length;
  // How much the stories verification may reach are trending on Google: it checks the most-read
  // first, so the run's limited searches go to what readers are looking for (trending.ts).
  run.stageDetail = "Measuring how much the top stories are trending";
  const likely = [...run.candidates]
    .sort(
      (a, b) => Number(b.verifiable === true) - Number(a.verifiable === true) || a.rank - b.rank,
    )
    .slice(0, TREND_BEFORE_VERIFY);
  run.counts.trendMeasured = await measureTrending(run, likely).catch(() => 0);
  run.timings.push({ stage: "rank", ms: Date.now() - rankStarted });
}
