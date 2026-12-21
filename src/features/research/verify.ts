import "server-only";
import { DEFAULT_SOURCES, sourceDomain } from "@/features/dashboard/data";
import type { ServerEnv } from "@/lib/env";
import { pool } from "@/lib/pool";
import { FetchError, fetchApproved, isWithinDomain } from "@/lib/safe-fetch";
import { buildDraftQueue, verificationScore } from "./draft-score";
import {
  articleText,
  documentText,
  namesOrganisation,
  namesOrganisationExactly,
  relevantExcerpt,
} from "./extract";
import {
  CLAIM_AMOUNT,
  basisAndPeriod,
  checkFigure,
  claimsOrder,
  dateHint,
  movementCheck,
  orderFirmness,
  stageSupported,
} from "./figures";
import { storyFlags, wireOf } from "./flags";
import {
  extractClaims,
  matchEvidence,
  type EvidenceLink,
  type ExtractedClaim,
  type GeminiAccess,
} from "./gemini";
import {
  cachedOfficialDomain,
  domainFromFiling,
  knownAuthorityDomain,
  searchOfficialDomain,
  type DomainCheck,
} from "./official-domains";
import {
  OFFICIAL_FEEDS,
  cacheDocumentText,
  findOfficialDocuments,
  pollOfficialFeeds,
  type OfficialFeed,
} from "./official-index";
import { normalizeCompany } from "./company-name";
import { rememberCompanyDomain, resolveCompany } from "./companies";
import { OFFICIAL_PUBLISHER } from "./official-discovery";
import { passIdFor, type Ledger } from "./operations";
import { tavilyUsedThisMonth } from "./background";
import { draftBlock, eventKeys, mainClaim, sameEvent } from "./event";
import { saveEvidence, saveRun, stepInterrupted } from "./run-store";
import { billingMonth } from "./tavily-budget";
import { freshSince, isFresh } from "./freshness";
import { draftedEvents } from "./seen-stories";
import { dedupBeforeVerify, releaseAiTwins } from "./verify-dedup";
import { searchOfficial, searchWeb, type TavilyAccess } from "./tavily";
import {
  DRAFT_BACKUPS,
  DRAFT_MIN,
  DRAFT_TARGET,
  KEY_CLAIMS,
  decidesStory,
  type CandidateReport,
  type CandidateStatus,
  type ClaimAssessment,
  type CalculationCheck,
  type ClaimStatus,
  type EvidenceRecord,
  type ResearchRun,
  type SearchStep,
} from "./types";

const CONCURRENCY = 3;
/** Per verification pass (a retry gets a fresh allowance). */
// Sized for NEWS_RESEARCH_MAX_VERIFY stories plus up to MAX_EXTRA more (about 6.5 searches and 2.5
// Gemini calls a story since the deeper search of Dec 2026), so a pass can still check up to 40
// stories to reach DRAFT_MIN..DRAFT_TARGET drafts. The month's budget (TAVILY_MONTHLY_LIMIT) still
// applies on top.
const MAX_TAVILY_CALLS = 260;
const MAX_GEMINI_CALLS = 100;
// 35 minutes (25 until Dec 2026: the 11 Dec evening run checked 24 of 115 stories before it).
// Ticks run until 20:55, so even the 18:30 run has time to finish and draft.
const TIME_LIMIT_MS = 35 * 60_000;
/** Extra stories verified (in the same order) while the draft queue has fewer than DRAFT_TARGET. */
const MAX_EXTRA = 28;
/**
 * Tavily searches one story may use: its even share of the pass's budget over the
 * NEWS_RESEARCH_MAX_VERIFY places, within these bounds. 11 Dec 2026: with no per-story share the
 * first stories used the run's 89 searches and the other 25 were checked without Tavily (0
 * verified). The main claim is searched first, so a small share goes to the headline's news.
 */
const MIN_STORY_SEARCHES = 4;
const MAX_STORY_SEARCHES = 10;
// Raised from 2 and 4 (Dec 2026, Tavily Project plan: 4,000 searches a month): a claim whose
// exchange filing wasn't found keeps room to search the company's own site and AMFI/SEBI, instead
// of skipping them as "allowance used up".
const PAGES_PER_CLAIM = 3;
const ATTEMPTS_PER_CLAIM = 6;
const SNIPPETS_PER_CLAIM = 2;
// Every claim gets its own best evidence first (pickForModel), so 12 covers 6 claims twice over.
const EVIDENCE_TO_MODEL = 12;
// Per document; claims share it turn by turn (see relevantExcerpt).
const EXCERPT_CHARS = 6000;
// 10 s (20 until Dec 2026): 12 timeouts cost the 11 Dec evening run minutes of waiting. A host
// that times out once is not read again in the same pass (slowHosts), nor is one that refuses us
// (refusingHosts: 21 Dec 2026, perion.com and cmegroup.com refused 5 reads each).
const DOC_TIMEOUT_MS = 10_000;
/** An official story's own document is the best evidence there is: it gets longer, and a retry. */
const OWN_DOC_TIMEOUT_MS = 25_000;
/** A feed's own description (RBI's carries the whole release) stands in for an unreadable page. */
const FEED_TEXT_MIN = 300;
/** Official stories' own documents read this pass, by URL: claims and evidence use one copy. */
const ownDocText = new Map<string, string>();
/** A page's site for counting, without "www.". */
function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

/** Failed page fetches kept per run (reason: URL) to trace provider errors. */
const MAX_FETCH_FAILURES = 30;
/** Official sources dated this long before the story cannot confirm a new event. */
const STALE_MS = 180 * 24 * 3_600_000;
/** Results are quarterly: an older results document is a previous quarter's, not this one's. */
const EARNINGS_STALE_MS = 60 * 24 * 3_600_000;

const EXCHANGES = ["bseindia.com", "nseindia.com"];
const SEBI = "sebi.gov.in";
/** An offer document filed with SEBI (DRHP, RHP, prospectus): the company's own filing. */
const SEBI_OFFER_DOC = /\/filings\/public-issues\//i;
/** Regulators searched for company claims (mutual funds, US filings): their pages speak for themselves. */
const REGULATOR_HOSTS = ["amfiindia.com", "sebi.gov.in", "sec.gov"];
/** Company claims of these types are filed with the exchanges, so filings are searched first. */
const FILING_TYPES = new Set([
  "earnings",
  "corporate_action",
  "ipo",
  "acquisition",
  "partnership",
  "leadership_change",
]);
/** Claims about a specific dated event (an old document cannot confirm them). */
const TIME_BOUND = new Set([
  ...FILING_TYPES,
  "regulation",
  "pricing",
  "product_launch",
  "macro",
  "market_movement",
]);
/** Major publishers for independent corroboration (secondary evidence only). */
/**
 * Where independent reports are searched (corroboration): the news sites research reads, plus
 * wires that are no longer discovery sources but still report Indian business news.
 */
const NEWS_DOMAINS = [
  ...new Set([...DEFAULT_SOURCES.map(sourceDomain), "reuters.com", "bloomberg.com"]),
];
/** Stories found in a regulator's or exchange's own feed (official discovery), by publisher. */
const OFFICIAL_PUBLISHERS = new Set(Object.values(OFFICIAL_PUBLISHER));
const FEED_SOURCES = [...new Set(OFFICIAL_FEEDS.map((f) => f.source))];

const MUTUAL_FUND = /mutual fund|\bnav\b|\bamc\b|\bscheme\b|\bsip\b|\bnfo\b|\betf\b/i;
const INDIAN = /₹|\brs\.?\s|\binr\b|crore|lakh|\bindia|\bsebi\b|\brbi\b|\bnse\b|\bbse\b/i;
const US = /\$|\bus\b|\bu\.s\.|\bnasdaq\b|\bnyse\b/i;

/**
 * Pages that are never evidence: careers, help, search, login, contact, live quotes/market data,
 * exchange notices and quote pages (not a company's filing), course and exam pages.
 */
const NOT_EVIDENCE =
  /\/(?:careers?|jobs?|help|faqs?|support|search|login|sign-?in|contact(?:-us)?|get-quotes?|market-data|stock-share-price|mediacoverage|UploadDocs\/Notices|our-centre|exams?)(?:[/?.#]|$)/i;
/** Branch / store / dealer locators and shops (locator.iocl.com, branches.muthootfinance.com). */
const NOT_EVIDENCE_HOST =
  /^(?:www\.)?(?:locator|branch(?:es)?|stores?|shop|dealers?|careers|jobs)\./i;
/** Annual reports (huge, rarely the event) and exchange language mirrors (duplicates). */
const SKIP =
  /annual[_-]?reports?|\/AR_\d|\/(?:hindi|bengali|telugu|marathi|gujarati|tamil|kannada|malayalam|odia|punjabi)\//i;
/**
 * A filing is the company's own only if it names the company near the top (letterhead / opening
 * lines); a later mention means another filer's document (e.g. a supplier naming its customer).
 */
const LETTERHEAD_CHARS = 3000;
// Exact name: "Mahindra & Mahindra" is not Mahindra Logistics or Mahindra & Mahindra Financial Services.
const filedBy = (text: string, company: string) =>
  namesOrganisationExactly(text.slice(0, LETTERHEAD_CHARS), company);

const PREFERRED =
  /investor|press|media|news|announcement|corpfiling|result|disclosure|circular|\.pdf(?:$|\?)/i;

const RETRYABLE = new Set<CandidateStatus>([
  "verification_failed",
  "not_processed",
  "queued",
  "pending_evidence",
  "verifying",
]);
/** Statuses of a story whose verification attempt has ended (failed ones included). */
const FINISHED = new Set<CandidateStatus>([
  "already_covered",
  "verified",
  "partially_verified",
  "conflicting_evidence",
  "unverified",
  "verification_failed",
]);
const NOT_FALSE = "This does not mean the story is false.";

type Claim = ExtractedClaim & {
  id: string;
  /** From the company list: official domains validated in earlier runs. */
  registryDomains?: string[];
  /** The listed parent that files with the exchanges for this (unlisted) subsidiary. */
  parentName?: string | null;
  /** The company list's name for it ("State Bank of India" for "SBI"): documents use the full name. */
  registryName?: string | null;
  /** Where verification looked for this claim (shared with its ClaimAssessment). */
  plan?: SearchStep[];
};

/** Records one place looked for a claim's evidence (shown to editors as "Where we looked"). */
function note(cl: Claim, source: string, outcome: SearchStep["outcome"], detail: string) {
  (cl.plan ??= []).push({ source, outcome, detail });
}

/** Failed page reads kept per story. */
const MAX_STORY_FAILURES = 10;

/** The filing is the claim's company's, or its listed parent's (which files for a subsidiary). */
const filedFor = (text: string, cl: Claim) =>
  filedBy(text, cl.authority) ||
  (!!cl.registryName && filedBy(text, cl.registryName)) ||
  (!!cl.parentName && filedBy(text, cl.parentName));
const namesFor = (text: string, cl: Claim) =>
  namesOrganisationExactly(text, cl.authority) ||
  (!!cl.registryName && namesOrganisationExactly(text, cl.registryName)) ||
  (!!cl.parentName && namesOrganisationExactly(text, cl.parentName));
/**
 * Every word of the company's name appears (any case, any order): for documents that print names
 * in capitals after a title ("Red Herring Prospectus CARLSBERG INDIA LIMITED"), which the exact
 * match reads as another name.
 */
const mentions = (text: string, cl: Claim) =>
  [cl.authority, cl.registryName, cl.parentName].some(
    (name) => !!name && namesOrganisation(text, name),
  );

/** A domain the company list already holds for this company (validated in an earlier run). */
function registryDomain(cl: Claim): DomainCheck | null {
  const domain = cl.registryDomains?.[0];
  return domain
    ? {
        entity: cl.authority,
        domain,
        status: "validated",
        reason: "Validated earlier (company list)",
      }
    : null;
}

type Evidence = {
  record: EvidenceRecord;
  /** Full retrieved text (page) or snippet; server-side only. */
  text: string;
  claimIds: Set<string>;
};

type Ctx = {
  run: ResearchRun;
  tavily: TavilyAccess;
  fast: GeminiAccess;
  reasoning: GeminiAccess;
  deadline: number;
  stopReason: string | null;
  /** Evidence URLs per story + organisation + site set, so each is searched once (not per claim). */
  searched: Map<string, string[]>;
};

// ponytail: in-memory page cache (24h) so retries don't re-download the same documents; full
// text never leaves the server. Lost on restart.
const pageCache = ((
  globalThis as { __evidencePages?: Map<string, { text: string; until: number }> }
).__evidencePages ??= new Map());

const host = (url: string) => new URL(url).hostname.toLowerCase().replace(/^www\./, "");

function countError(run: ResearchRun, provider: string, e: unknown) {
  // Searches we skipped ourselves (Tavily out for the pass) are one warning, not an error each.
  if (e instanceof FetchError && e.message.startsWith("Tavily skipped")) return;
  const key = `${provider}:${e instanceof FetchError ? e.kind : "unavailable"}`;
  run.errorCounts[key] = (run.errorCounts[key] ?? 0) + 1;
}

function markNotProcessed(c: CandidateReport, reason: string) {
  c.status = "not_processed";
  c.statusReason = reason;
}

function warnOnce(run: ResearchRun, message: string) {
  if (!run.warnings.includes(message)) run.warnings.push(message);
}

/** Statuses of a story waiting for (or interrupted during) verification in this pass. */
const PENDING = new Set<CandidateStatus>(["queued", "pending_evidence", "verifying"]);

/** A quarterly/half-year results story (the bulk of the news in results season). */
const RESULTS_HEADLINE =
  /\bQ[1-4]\b|\bH[12]\b|\bresults?\b|\bearnings\b|\bnet (?:profit|loss)\b|\bprofit (?:rises?|jumps?|falls?|declines?|drops?|surges?|grows?|doubles|plunges?)\b|\bquarter(?:ly)?\b/i;

/**
 * Whether a story is checked without an editor asking: not one Gemini judged unverifiable (a
 * preview, a price move, a remark: no official record exists yet, so its searches were spent for
 * nothing), unless a regulator's or exchange's own feed published it (its document is the evidence).
 */
export function checkedAutomatically(c: Pick<CandidateReport, "verifiable" | "publisher">) {
  return c.verifiable !== false || OFFICIAL_PUBLISHERS.has(c.publisher);
}
const NOT_VERIFIABLE =
  "Gemini: no official record to check this against (a preview, price move or remark), so no searches were spent on it. Use “Verify this story” to check it anyway.";

/**
 * Verification order: verifiable (official-announcement) stories first (and official feeds' own),
 * then unscreened ones, then the most trending on Google News (trending.ts; unmeasured after),
 * then by rank, with at most half of the first `limit` being results stories; the rest of those
 * places go to the next best other stories (deals, regulator actions, appointments, data). On
 * 1 Nov 2026 results took 10 of the 12 places. Stories not checkedAutomatically come last, after
 * every other (they're checked only to reach DRAFT_MIN). Same order on retries.
 */
export function verifyOrder(
  run: Pick<ResearchRun, "candidates"> & Partial<Pick<ResearchRun, "window">>,
  limit: number,
): CandidateReport[] {
  // Fresh first (published since about the previous scheduled run, freshness.ts): every fresh
  // story before any older one. Then verifiable (only those can pass), then the most trending
  // (measured at the end of ranking; unmeasured last), then rank; older ones the latest first.
  const since = freshSince(run);
  const stale = (c: CandidateReport) => (isFresh(c.publishedAt, since) ? 0 : 1);
  const tier = (c: CandidateReport) =>
    c.verifiable === true || OFFICIAL_PUBLISHERS.has(c.publisher)
      ? 0
      : c.verifiable === undefined
        ? 1
        : 2;
  const all = [...run.candidates].sort(
    (a, b) =>
      stale(a) - stale(b) ||
      tier(a) - tier(b) ||
      // Older stories: the latest first.
      (stale(a) === 1 ? (b.publishedAt ?? "").localeCompare(a.publishedAt ?? "") : 0) ||
      (b.trend?.score ?? -1) - (a.trend?.score ?? -1) ||
      a.rank - b.rank,
  );
  const sorted = all.filter(checkedAutomatically);
  const manualOnly = all.filter((c) => !checkedAutomatically(c));
  const maxResults = Math.ceil(limit / 2);
  const slate: CandidateReport[] = [];
  const waiting: CandidateReport[] = [];
  let results = 0;
  for (const c of sorted) {
    const isResults = RESULTS_HEADLINE.test(c.headline);
    if (slate.length < limit && (!isResults || results < maxResults)) {
      slate.push(c);
      if (isResults) results++;
    } else waiting.push(c);
  }
  // Too few other stories: results fill the remaining places, best first.
  while (slate.length < limit && waiting.length > 0) slate.push(waiting.shift()!);
  return [...slate, ...waiting, ...manualOnly];
}

/** Searches per story: the pass's share split evenly over the verified places (see MIN/MAX). */
export function storySearchCap(share: number | undefined, places: number): number {
  if (share === undefined) return MAX_STORY_SEARCHES;
  return Math.min(
    MAX_STORY_SEARCHES,
    Math.max(MIN_STORY_SEARCHES, Math.floor(share / Math.max(1, places))),
  );
}

/**
 * The pass's Tavily access for one story: refuses (before any request, like the pass's own limit)
 * once the story has used `cap` searches. The pass's own checks still run first.
 */
export function storyTavily(access: TavilyAccess, cap: number): TavilyAccess {
  let used = 0;
  return {
    ...access,
    spendCall: () => {
      if (used >= cap)
        throw new FetchError("quota", `Tavily skipped: this story's ${cap} searches are used`);
      access.spendCall();
      used++;
    },
  };
}

/** Searches left of the month's budget for this pass (Infinity with no monthly cap). */
function searchesLeft(run: ResearchRun): number {
  const pass = run.verifyPass;
  if (!pass || pass.tavilyOut) return 0;
  return pass.tavilyCap === undefined ? Infinity : pass.tavilyCap - run.counts.searchesUsed;
}

/**
 * Starts a verification pass (Step 5): the top NEWS_RESEARCH_MAX_VERIFY stories are queued; the
 * rest are not processed unless the pass extends. `retry`: only stories that failed or were not
 * processed are queued again (same Run ID); finished stories are left as they are.
 */
export function beginVerifyPass(run: ResearchRun, env: ServerEnv, retry = false) {
  const limit = env.NEWS_RESEARCH_MAX_VERIFY;
  const order = verifyOrder(run, limit);
  if (!retry)
    for (const c of order)
      if (!checkedAutomatically(c)) markNotProcessed(c, NOT_VERIFIABLE);
      else if (order.indexOf(c) >= limit)
        markNotProcessed(c, `Not in the top ${limit} verified per run (NEWS_RESEARCH_MAX_VERIFY).`);
  for (const c of order.slice(0, limit)) {
    if (!checkedAutomatically(c)) continue; // only towards DRAFT_MIN (verifyStep) or by an editor
    if (retry && !RETRYABLE.has(c.status)) continue;
    c.status = "queued";
    c.statusReason = "Waiting for verification.";
  }
  run.verifyPass = {
    startedAt: new Date().toISOString(),
    searchesAtStart: run.counts.searchesUsed,
    aiCallsAtStart: run.counts.aiCallsUsed,
    extra: 0,
    stopReason: null,
    // A retry re-checks failed stories only: the duplicate check already ran on the first pass.
    ...(!retry && { dedupPending: true }),
  };
  delete run.passIds?.verify; // a new pass: its calls are journaled (and budgeted) afresh
  run.stage = "processing";
  run.currentStep = "verify";
}

/**
 * Queues one story an editor chose (e.g. ranked below the verified places) as a verification pass
 * of its own: only this story, and the pass never extends to others. Returns why it can't, or null.
 */
export function queueStory(run: ResearchRun, candidateId: string): string | null {
  const c = run.candidates.find((x) => x.id === candidateId);
  if (!c) return "That story is not in this run.";
  if (c.status === "verified") return "This story is already verified.";
  if (PENDING.has(c.status)) return "This story is already waiting for verification.";
  c.status = "queued";
  c.statusReason = "Waiting for verification (chosen by an editor).";
  run.verifyPass = {
    startedAt: new Date().toISOString(),
    searchesAtStart: run.counts.searchesUsed,
    aiCallsAtStart: run.counts.aiCallsUsed,
    extra: MAX_EXTRA, // no extension: only the chosen story
    stopReason: null,
  };
  delete run.passIds?.verify;
  run.stage = "processing";
  run.currentStep = "verify";
  return null;
}

/**
 * One verification step: verifies the next CONCURRENCY queued stories. When none are left and the
 * draft queue (one story per event) has fewer than DRAFT_TARGET, the pass extends to the next
 * stories in the same order (up to MAX_EXTRA). Returns true when the pass is finished.
 */
export async function verifyStep(run: ResearchRun, env: ServerEnv): Promise<boolean> {
  const missing = [
    !env.TAVILY_API_KEY && "TAVILY_API_KEY",
    !env.GEMINI_API_KEY && "GEMINI_API_KEY",
  ].filter(Boolean);
  if (missing.length > 0 || run.candidates.length === 0) {
    if (missing.length > 0)
      warnOnce(run, `Verification skipped: ${missing.join(" and ")} not set. Stories stay queued.`);
    delete run.verifyPass;
    return true;
  }
  if (!run.verifyPass) {
    // A new pass reads the official feeds first (each at most every 15 minutes), so the index is
    // fresh even without the cron tick. A failure only means fewer index hits, never a failed pass.
    await pollOfficialFeeds().catch((e: unknown) => console.error("official feed poll failed", e));
    beginVerifyPass(run, env);
  }
  const pass = run.verifyPass!;
  // What is left of the month's Tavily budget, fixed when the pass starts, and each story's share of
  // it. Until Dec 2026 a pass got only an even share of it over the runs left in the month, which
  // stopped runs mid-verification ("this run's share … 85 searches is used"); now a pass may use
  // what is left (MAX_TAVILY_CALLS still caps one pass).
  if (pass.storyCap === undefined) {
    // Events earlier runs drafted: the same news from another publisher is not checked again.
    run.draftedEvents = await draftedEvents(run.runId).catch(() => run.draftedEvents ?? []);
    let share: number | undefined;
    if (env.TAVILY_MONTHLY_LIMIT !== undefined && pass.tavilyCap === undefined) {
      const used = await tavilyUsedThisMonth().catch(() => 0);
      // The billing month (the plan renews on the day it started, API_USAGE_FROM), not the calendar one.
      const cycle = billingMonth(new Date(), env.API_USAGE_FROM);
      share = Math.max(0, env.TAVILY_MONTHLY_LIMIT - used);
      pass.tavilyCap = run.counts.searchesUsed + share;
      if (share === 0)
        pass.tavilyOut = `this month's Tavily budget (${env.TAVILY_MONTHLY_LIMIT} searches, TAVILY_MONTHLY_LIMIT) is used up; it renews on ${cycle.end}`;
    } else if (pass.tavilyCap !== undefined) share = pass.tavilyCap - pass.searchesAtStart;
    pass.storyCap = storySearchCap(share, env.NEWS_RESEARCH_MAX_VERIFY);
  }
  const started = Date.now();
  const limit = env.NEWS_RESEARCH_MAX_VERIFY;
  const order = verifyOrder(run, limit);

  if (!pass.stopReason && started > Date.parse(pass.startedAt) + TIME_LIMIT_MS)
    pass.stopReason = `Time limit (${TIME_LIMIT_MS / 60_000} min) reached.`;
  // Every provider call of the pass is journaled and reserved against the pass's budget in the
  // database before it is sent, so the budget holds across crashed and repeated steps.
  const ledger: Ledger = {
    runId: run.runId,
    stage: "verify",
    passId: await passIdFor(run, "verify"),
    limits: { tavily: MAX_TAVILY_CALLS, gemini: MAX_GEMINI_CALLS },
  };
  const fast = {
    apiKey: env.GEMINI_API_KEY!,
    model: env.GEMINI_MODEL_FAST,
    spendCall: () => void run.counts.aiCallsUsed++,
    ledger,
  };
  if (pass.dedupPending && !pass.stopReason) {
    // Two reports of one event: only the first in this order is verified (one fast-model call).
    run.stageDetail = "Checking the stories for repeats of one event";
    const pool = order.filter(
      (c, i) =>
        checkedAutomatically(c) &&
        (c.status === "queued" || (i >= limit && c.status === "not_processed")),
    );
    try {
      const freed = await dedupBeforeVerify(run, pool, fast);
      // The places of queued stories set aside go to the next ones in the order.
      for (const c of order
        .filter((x, i) => i >= limit && x.status === "not_processed" && checkedAutomatically(x))
        .slice(0, freed)) {
        c.status = "queued";
        c.statusReason =
          "Waiting for verification (in place of a repeat of another story's event).";
      }
    } catch (e) {
      pass.stopReason = `${e instanceof FetchError ? e.message : "Gemini failed"}.`;
    }
    delete pass.dedupPending;
  }
  let batch = pass.stopReason
    ? []
    : order.filter((c) => PENDING.has(c.status)).slice(0, CONCURRENCY);
  // Fewer than DRAFT_TARGET stories can be drafted: verify the next ones in the same order. Below
  // DRAFT_MIN this goes on whatever was found so far; above it, only while checking has paid off.
  const queued = buildDraftQueue(run.candidates, DRAFT_TARGET).length;
  const short =
    batch.length === 0 && !pass.stopReason && pass.extra < MAX_EXTRA && queued < DRAFT_TARGET;
  const belowMin = queued < DRAFT_MIN;
  // Stories Gemini judged unverifiable only while below DRAFT_MIN (they come last in the order).
  const next = () =>
    order.filter(
      (c, i) => c.status === "not_processed" && (checkedAutomatically(c) ? i >= limit : belowMin),
    );
  if (short && searchesLeft(run) < MIN_STORY_SEARCHES) {
    // Checked without Tavily, a news story is rarely verified; an official story (SEBI, RBI, an
    // exchange) is checked from its own document, so those still go on towards the minimum.
    batch = belowMin
      ? next()
          .filter((c) => OFFICIAL_PUBLISHERS.has(c.publisher))
          .slice(0, Math.min(CONCURRENCY, MAX_EXTRA - pass.extra))
      : [];
    pass.extra = batch.length > 0 ? pass.extra + batch.length : MAX_EXTRA;
    if (batch.length === 0)
      warnOnce(
        run,
        `No further stories were verified: ${pass.tavilyOut ?? "this month's Tavily budget is used up"}. Stories checked without searches are rarely verified.`,
      );
  } else if (short && !belowMin && !extensionWorthwhile(run)) {
  } else if (short) {
    batch = next().slice(0, Math.min(CONCURRENCY, MAX_EXTRA - pass.extra));
    pass.extra += batch.length;
  }

  if (batch.length === 0) {
    for (const c of order)
      if (PENDING.has(c.status))
        markNotProcessed(c, `${pass.stopReason ?? "Stopped."} Not verified; retry to continue.`);
    if (pass.stopReason)
      warnOnce(run, `Verification stopped early: ${pass.stopReason} Use Retry to continue.`);
    if (pass.tavilyOut)
      warnOnce(
        run,
        `Tavily searches stopped: ${pass.tavilyOut}. Stories were checked only with official feeds and pages already known, so fewer may be verified.`,
      );
    summarise(run);
    run.timings.push({ stage: "verify", ms: Date.now() - Date.parse(pass.startedAt) });
    delete run.verifyPass;
    return true;
  }

  const ctx: Ctx = {
    run,
    tavily: {
      apiKey: env.TAVILY_API_KEY,
      // Refused before any request once Tavily is out for this pass (plan limit or monthly share).
      spendCall: () => {
        if (
          !pass.tavilyOut &&
          pass.tavilyCap !== undefined &&
          run.counts.searchesUsed >= pass.tavilyCap
        )
          pass.tavilyOut = `this month's Tavily budget (TAVILY_MONTHLY_LIMIT) is used up`;
        if (pass.tavilyOut) throw new FetchError("quota", `Tavily skipped: ${pass.tavilyOut}`);
        run.counts.searchesUsed++;
      },
      onQuota: (e) => {
        pass.tavilyOut ??= `Tavily's plan limit is reached (${e.message}); the free plan resets on the 1st`;
      },
      ledger,
    },
    fast,
    reasoning: {
      apiKey: env.GEMINI_API_KEY!,
      model: env.GEMINI_MODEL_REASONING,
      spendCall: () => void run.counts.aiCallsUsed++,
      ledger,
    },
    deadline: Date.parse(pass.startedAt) + TIME_LIMIT_MS,
    stopReason: null,
    searched: new Map(),
  };
  const done = run.candidates.filter((c) => FINISHED.has(c.status)).length;
  run.stage = "processing";
  run.currentStep = "verify";
  run.stageDetail = `Verifying stories ${done + 1}–${done + batch.length}`;
  await pool(batch, CONCURRENCY, async (c) => {
    if (ctx.stopReason)
      return markNotProcessed(c, `${ctx.stopReason} Not verified; retry to continue.`);
    // Cancelled, or this step's lock taken over: spend no more API calls on this step.
    const interrupted = await stepInterrupted(run.runId);
    if (interrupted) return markNotProcessed(c, `${interrupted} Not verified; retry to continue.`);
    // Each story gets its share of the pass's searches, so the first stories can't use them all.
    const storyCtx: Ctx = {
      ...ctx,
      tavily: storyTavily(ctx.tavily, pass.storyCap ?? MAX_STORY_SEARCHES),
    };
    await verifyCandidate(c, storyCtx);
    ctx.stopReason ??= storyCtx.stopReason;
    // Its event can't be drafted from this report: another report set aside for it is checked.
    if (FINISHED.has(c.status)) releaseAiTwins(run, c);
    summarise(run);
    // Finished stories survive a cut-off step; a failure here also fails the step's final save.
    void saveRun(run).catch((e: unknown) => console.error("saveRun failed", run.runId, e));
  });
  pass.stopReason ??= ctx.stopReason;
  summarise(run);
  return false;
}

/**
 * Worth verifying more stories to fill the draft queue: at least one story checked so far can be
 * drafted. None means a provider outage or nothing checkable today, and more would spend credits
 * for nothing.
 */
export function extensionWorthwhile(run: Pick<ResearchRun, "candidates">): boolean {
  return buildDraftQueue(run.candidates, DRAFT_TARGET).length > 0;
}

/** Counts and the draft queue, from the candidates' current statuses. */
function summarise(run: ResearchRun) {
  const processed = run.candidates.filter((c) => FINISHED.has(c.status));
  run.counts.processed = processed.length;
  run.counts.verified = processed.filter((c) => c.status === "verified").length;
  run.counts.held = processed.length - run.counts.verified;
  run.counts.notProcessed = run.candidates.filter((c) => c.status === "not_processed").length;
  // A few more than DRAFT_TARGET: a story whose draft fails is replaced by the next one.
  run.draftQueue = buildDraftQueue(run.candidates, DRAFT_TARGET + DRAFT_BACKUPS, freshSince(run));
}

function resetForVerification(c: CandidateReport) {
  c.claims = [];
  c.evidence = [];
  c.entities = [];
  c.officialSources = [];
  c.evidenceSearchFailures = 0;
  c.primaryEvidenceFound = false;
  c.independentSources = 0;
  c.verificationScore = null;
  c.verificationScoreReasons = [];
  c.retrievalFailures = [];
  c.flags = [];
  delete c.originalSource;
  delete c.eventKeys;
  delete c.draftBlock;
  delete c.coveredBy;
  delete c.dedupChecked;
  delete c.aiDuplicateOf;
}

async function verifyCandidate(c: CandidateReport, ctx: Ctx): Promise<void> {
  const { run } = ctx;
  resetForVerification(c);
  try {
    c.status = "pending_evidence";
    c.statusReason = "Reading the article.";
    const story = await readArticle(c, ctx);

    c.status = "verifying";
    c.statusReason = "Extracting claims.";
    const extracted = await extractClaims(
      { headline: c.headline, publisher: c.publisher, text: story },
      ctx.fast,
    );
    c.entities = extracted.entities;
    c.originalSource = extracted.originalSource ?? "";
    // Share-price and market-cap moves are never in a company's or regulator's own document, so
    // they are not checked and don't count against the story (1 Nov 2026: "shares ended 2.27% higher").
    // Opinions are no one's official fact to confirm: shown, never checked.
    const claims: Claim[] = extracted.claims.map((cl, i) => ({
      id: `${c.id}-k${i + 1}`,
      ...cl,
      basis: cl.basis ?? "fact",
      eventDate: cl.eventDate ?? "",
      materiality: cl.type === "market_movement" || cl.basis === "opinion" ? "low" : cl.materiality,
      plan: [],
    }));
    // The company list: domains validated in earlier runs, and the listed parent of a subsidiary.
    for (const cl of claims)
      if (cl.authorityKind === "company") {
        const found = await resolveCompany(cl.authority).catch(() => null);
        cl.registryDomains = found?.company?.domains ?? [];
        cl.parentName = found?.parentName ?? null;
        cl.registryName = found?.company?.name ?? null;
      }
    c.claims = claims.map((cl): ClaimAssessment => ({
      id: cl.id,
      claim: cl.text,
      type: cl.type,
      status: "unverified",
      materiality: cl.materiality,
      authority: cl.authority,
      authorityKind: cl.authorityKind,
      ...(cl.parentName && { parentName: cl.parentName }),
      figures: cl.figures,
      stage: cl.stage,
      basis: cl.basis,
      eventDate: cl.eventDate,
      searchPlan: cl.plan, // filled while collecting evidence
      links: [],
      evidenceUrls: [],
      explanation:
        cl.type === "market_movement"
          ? "Share-price and market moves are not checked against official sources."
          : cl.basis === "opinion"
            ? "An opinion or view: not checked."
            : cl.materiality === "low"
              ? "Low materiality: not checked."
              : "",
      gaps: "",
    }));
    // The headline's news is searched first (a story's searches are limited), then the core claims.
    const main = mainClaim(c);
    const weight = (cl: Claim) => (cl.id === main?.id ? 0 : cl.materiality === "high" ? 1 : 2);
    const material = claims
      .filter((cl) => cl.materiality !== "low")
      .sort((a, b) => weight(a) - weight(b));
    // Only the KEY_CLAIMS are searched for and decide the story: the headline's news and the next
    // most important facts; a forecast never is (no one's record yet) unless it is the news. The
    // other material claims are matched against the evidence those searches found (no searches of
    // their own), so drafts can still use what it confirms.
    const key = material
      .filter((cl) => cl.id === main?.id || cl.basis !== "forecast")
      .slice(0, KEY_CLAIMS);
    for (const a of c.claims)
      if (a.materiality !== "low" && !key.some((cl) => cl.id === a.id)) a.supporting = true;
    if (key.length === 0) return finish(c, "No material claims found in the article.");
    // Same event as a story already drafted (an earlier run) or confirmed in this run: another
    // publisher's report of it would be a duplicate article, so its searches are saved.
    c.eventKeys = eventKeys(c);
    const covered = c.eventKeys.length > 0 ? coveredBy(c, run) : null;
    if (covered) {
      c.status = "already_covered";
      c.statusReason = covered.reason;
      if (covered.twinId) c.coveredBy = covered.twinId;
      c.claimCounts = countClaims(c.claims);
      c.verificationScore = null;
      c.verificationScoreReasons = [];
      return;
    }

    c.statusReason = "Collecting official evidence.";
    const domains = new Map<string, DomainCheck>();
    const evidence = new Map<string, Evidence>(); // by URL
    for (const cl of key) await collectOfficial(c, cl, domains, evidence, ctx);
    c.officialSources = [...domains.values()];
    // An official document found while searching for one claim is excerpted for every claim of the
    // same organisation: one results filing holds the profit, revenue and leadership claims alike,
    // whichever search happened to find it (live run, 5 Nov 2026).
    for (const e of evidence.values())
      if (e.record.kind === "primary")
        for (const cl of material)
          if (cl.authority === e.record.organisation) e.claimIds.add(cl.id);
    // A regulator's or exchange's own announcement whose every claim rests on a current official
    // page: other outlets add nothing the gate needs, so their searches go to the next story.
    // (News stories keep the cross-check: their independent reports count in the draft queue.)
    const allOfficial =
      OFFICIAL_PUBLISHERS.has(c.publisher) &&
      key.every((cl) =>
        [...evidence.values()].some(
          (e) =>
            e.claimIds.has(cl.id) &&
            e.record.kind === "primary" &&
            e.record.retrieval === "page" &&
            !e.record.stale,
        ),
      );
    if (allOfficial)
      for (const cl of key)
        note(cl, "Other outlets", "skipped", "Every claim has a current official document.");
    else await collectSecondary(c, key, evidence, ctx);
    for (const cl of material)
      if (!key.includes(cl))
        note(
          cl,
          "Searches",
          "skipped",
          `A supporting detail: only matched against what the ${KEY_CLAIMS} key claims' searches found.`,
        );

    const items = [...evidence.values()];
    items.forEach((e, i) => (e.record.id = `${c.id}-e${i + 1}`));
    c.independentSources = independentPublishers(
      items,
      c.publisher,
      c.url,
      wireOf(c.originalSource ?? ""),
    );
    if (items.length === 0) {
      for (const a of c.claims)
        if (decidesStory(a)) a.explanation = `No evidence was retrieved. ${NOT_FALSE}`;
      return finish(c, "No official or independent evidence was retrieved.");
    }

    c.statusReason = "Matching claims to evidence.";
    const toModel = pickForModel(items, material);
    const excerpts = new Map(
      items.map((e) => [
        e.record.id,
        relevantExcerpt(
          e.text,
          material.filter((cl) => e.claimIds.has(cl.id) || e.record.kind === "secondary"),
          EXCERPT_CHARS,
        ),
      ]),
    );
    for (const e of items) {
      const excerpt = excerpts.get(e.record.id)!;
      e.record.excerpt = (excerpt.split(" … ")[1] ?? excerpt).slice(0, 300);
    }
    c.evidence = items.map((e) => e.record);
    // The passages the matcher sees are kept server-side for drafting (Step 6). Awaited: a draft
    // without its passages can't be checked, so a failed save fails this story's verification.
    await saveEvidence(
      run.runId,
      Object.fromEntries(
        toModel.map((e) => [
          e.record.id,
          {
            text: excerpts.get(e.record.id)!,
            organisation: e.record.organisation,
            url: e.record.url,
          },
        ]),
      ),
    );
    c.primaryEvidenceFound = items.some(
      (e) => e.record.kind === "primary" && e.record.retrieval === "page",
    );

    const links = await matchEvidence(
      {
        claims: material.map((cl) => ({
          id: cl.id,
          text: cl.text,
          authority: cl.authority,
          figures: cl.figures,
          stage: cl.stage,
        })),
        evidence: toModel.map((e) => ({
          id: e.record.id,
          sourceType: e.record.sourceType,
          organisation: e.record.organisation,
          url: e.record.url,
          title: e.record.title,
          excerpt: excerpts.get(e.record.id)!,
        })),
      },
      ctx.reasoning,
    );
    gate(c, material, toModel, links, domains, excerpts);
    c.flags = storyFlags(c, excerpts);
    c.draftBlock = draftBlock(c);
  } catch (e) {
    // A budget, or Gemini wanting paying first (402): every other story would fail the same way,
    // so the pass stops here instead of spending the rest of the run on errors.
    if (e instanceof FetchError && (e.kind === "budget" || e.kind === "payment")) {
      if (e.kind === "payment") countError(run, "gemini", e);
      ctx.stopReason ??= `${e.message}.`;
      return markNotProcessed(c, `${e.message}. Not verified; retry to continue.`);
    }
    // Gemini's cut-off or malformed answers are counted as Gemini's, not as "verification".
    countError(
      run,
      e instanceof FetchError && e.message.startsWith("Gemini") ? "gemini" : "verify",
      e,
    );
    c.status = "verification_failed";
    c.statusReason = `${e instanceof FetchError ? e.message : "Verification failed"}. ${NOT_FALSE}`;
    for (const a of c.claims) if (decidesStory(a)) a.status = "verification_failed";
    c.claimCounts = countClaims(c.claims);
  }
}

/** Why a story's event is already covered (drafted earlier, or confirmed in this run), or null. */
function coveredBy(
  c: CandidateReport,
  run: ResearchRun,
): { reason: string; twinId?: string } | null {
  if (sameEvent(run.draftedEvents, c.eventKeys))
    return { reason: "Already covered: an earlier run drafted this event from another report." };
  const twin = run.candidates.find(
    (o) =>
      o.id !== c.id &&
      sameEvent(o.eventKeys, c.eventKeys) &&
      (o.status === "verified" || o.status === "partially_verified") &&
      !o.draftBlock,
  );
  return twin
    ? {
        reason: `Already covered: the same event is confirmed in “${twin.headline}” (${twin.publisher}).`,
        twinId: twin.id,
      }
    : null;
}

/**
 * The evidence the matcher sees (at most EVIDENCE_TO_MODEL): every claim first gets its own best
 * item, then its second best, and so on, so no claim is left without the evidence found for it
 * (before, the first 8 by kind alone could all be one claim's pages). Best: official pages (fresh,
 * then stale), then official snippets, then secondary reports. Returned best first.
 */
export function pickForModel(
  items: readonly Evidence[],
  claims: readonly { id: string }[],
): Evidence[] {
  const priority = (e: Evidence) =>
    e.record.kind === "primary"
      ? e.record.retrieval === "page"
        ? e.record.stale
          ? 1
          : 0
        : 2
      : 3;
  const sorted = [...items].sort((a, b) => priority(a) - priority(b));
  const picked = new Set<Evidence>();
  for (let round = 0; picked.size < EVIDENCE_TO_MODEL; round++) {
    let added = false;
    for (const cl of claims) {
      if (picked.size >= EVIDENCE_TO_MODEL) break;
      const next = sorted.filter((e) => e.claimIds.has(cl.id) && !picked.has(e))[0];
      if (next) {
        picked.add(next);
        added = true;
      }
    }
    if (!added) break;
  }
  for (const e of sorted) {
    if (picked.size >= EVIDENCE_TO_MODEL) break;
    picked.add(e);
  }
  return sorted.filter((e) => picked.has(e));
}

/**
 * Lead article text from the publisher's own domain; headline (+ other titles) if unavailable. A
 * regulator's or exchange's own announcement (official discovery) is read as a document: often a
 * PDF, and its text is the story itself.
 */
async function readArticle(c: CandidateReport, ctx: Ctx): Promise<string> {
  const fallback = [c.headline, ...c.otherReports.map((r) => r.title)].join("\n");
  if (OFFICIAL_PUBLISHERS.has(c.publisher)) {
    const doc = await ownDocument(c, ctx);
    return doc ? `${c.headline}\n${doc.slice(0, 20_000)}` : fallback;
  }
  const page = await fetchPage(c.url, [host(c.url)], ctx, ["html"], c);
  if (page === null) return fallback;
  const { text } = articleText(page);
  return text.length > 0 ? `${c.headline}\n${text}` : fallback;
}

/**
 * An official story's own document (the regulator's or exchange's page or PDF): read with a longer
 * timeout and one retry, then, failing that, the feed's own description of it when that carries the
 * text. On 11 Dec 2026 "RBI cancels Certificate of Registration of 36 NBFCs", found in RBI's own
 * feed, ended Unverified: its page wasn't read, so the claims came from the headline alone and
 * the evidence search looked elsewhere. Null when there is no usable text.
 */
async function ownDocument(c: CandidateReport, ctx: Ctx): Promise<string | null> {
  const known = ownDocText.get(c.url);
  if (known) return known;
  let text: string | null = null;
  for (let attempt = 0; attempt < 2 && !text; attempt++) {
    const doc = await fetchPage(c.url, [host(c.url)], ctx, ["html", "pdf", "text"], c, {
      timeoutMs: OWN_DOC_TIMEOUT_MS,
      always: true,
    });
    if (doc && doc.trim().length >= 50) text = doc;
  }
  if (!text) {
    const [entry] = await findOfficialDocuments({
      sources: FEED_SOURCES,
      from: new Date(0),
      to: new Date(8.64e15),
      url: c.url,
      limit: 1,
    }).catch(() => []);
    const feedText = entry?.text || entry?.summary || "";
    if (feedText.trim().length >= FEED_TEXT_MIN) text = feedText;
  }
  if (text) {
    if (ownDocText.size > 200) ownDocText.clear();
    ownDocText.set(c.url, text);
  }
  return text;
}

/**
 * Text of a page/PDF through safe-fetch (cached 24h for retries); null on failure (counted,
 * never thrown). HTML is returned raw for `html`-only reads (article extraction needs markup).
 */
async function fetchPage(
  url: string,
  domains: readonly string[],
  ctx: Ctx,
  accept: ("html" | "pdf" | "text")[],
  /** The story being verified: failures are also kept on it. */
  c?: CandidateReport,
  /** timeoutMs: a longer wait; always: read even from a host that timed out this pass. */
  opts: { timeoutMs?: number; always?: boolean } = {},
): Promise<string | null> {
  const key = `${accept.join(",")}|${url}`;
  const cached = pageCache.get(key);
  if (cached && cached.until > Date.now()) return cached.text;
  const pass = ctx.run.verifyPass;
  const site = host(url);
  // A host that timed out or refused us once this pass would again: trying wastes the pass.
  if (!opts.always && (pass?.slowHosts?.includes(site) || pass?.refusingHosts?.includes(site)))
    return null;
  const { counts } = ctx.run;
  counts.pagesAttempted++;
  try {
    const doc = await fetchApproved(url, domains, accept, opts.timeoutMs ?? DOC_TIMEOUT_MS);
    const text =
      accept.length === 1 && accept[0] === "html"
        ? new TextDecoder().decode(doc.bytes)
        : await documentText(doc).catch(() => ""); // unreadable/scanned PDF → ""
    counts.pagesFetched++;
    pageCache.set(key, { text, until: Date.now() + 24 * 3_600_000 });
    return text;
  } catch (e) {
    if (e instanceof FetchError && e.kind === "blocked") {
      counts.pagesBlocked++;
      const host = hostOf(url);
      if (host) {
        const blocked = (ctx.run.blockedHosts ??= {});
        blocked[host] = (blocked[host] ?? 0) + 1;
      }
      if (pass && site) {
        pass.refusingHosts ??= [];
        if (!pass.refusingHosts.includes(site)) pass.refusingHosts.push(site);
      }
    }
    if (e instanceof FetchError && e.kind === "timeout" && pass && site) {
      pass.slowHosts ??= [];
      if (!pass.slowHosts.includes(site)) pass.slowHosts.push(site);
    }
    countError(ctx.run, "fetch", e);
    const failure = `${e instanceof FetchError ? e.message : "request failed"}: ${url}`;
    const failures = (ctx.run.fetchFailures ??= []);
    if (failures.length < MAX_FETCH_FAILURES) failures.push(failure);
    const mine = c ? (c.retrievalFailures ??= []) : null;
    if (mine && mine.length < MAX_STORY_FAILURES && !mine.includes(failure)) mine.push(failure);
    return null;
  }
}

/**
 * Where to look for a claim (dynamic, by authority and claim type):
 * Indian company filings (BSE/NSE) → the authority's own domain (known map, cache, the company's
 * own filing, then search) → mutual funds also AMFI + SEBI → US companies also SEC.
 */
async function collectOfficial(
  c: CandidateReport,
  cl: Claim,
  domains: Map<string, DomainCheck>,
  evidence: Map<string, Evidence>,
  ctx: Ctx,
) {
  const isCompany = cl.authorityKind === "company";
  const context = `${cl.text} ${cl.figures.join(" ")} ${c.headline}`;
  const indian = INDIAN.test(context);
  const budgetLeft = {
    attempts: ATTEMPTS_PER_CLAIM,
    pages: PAGES_PER_CLAIM,
    snippets: SNIPPETS_PER_CLAIM,
  };

  // Our own index of official announcements first: a current official page found there means no
  // web search for this claim (A2, 3 Dec 2026).
  if (await lookupIndexed(c, cl, domains, evidence, budgetLeft, ctx)) {
    ctx.run.counts.officialIndexHits = (ctx.run.counts.officialIndexHits ?? 0) + 1;
    note(cl, "Web search", "skipped", "A current official document was found in the index.");
    return;
  }

  // An IPO company isn't listed yet: its offer documents (DRHP, RHP, the price band notice) are
  // with SEBI and the exchanges' public issue pages, not its own filings (11 Dec 2026: the
  // Svatantra Microfin price band story had 0 of 6 claims fully verified).
  const filingSites = cl.type === "ipo" ? [...EXCHANGES, SEBI] : EXCHANGES;
  if (isCompany && indian && FILING_TYPES.has(cl.type)) {
    // A subsidiary's filings are its listed parent's, so the parent is searched for.
    await searchAndRead(
      c,
      cl,
      filingSites,
      evidence,
      budgetLeft,
      ctx,
      cl.parentName ? `${cl.parentName} ${c.headline}` : undefined,
    );
    // The headline wording often misses the filing itself; ask again in the filing's own words.
    const freshFiling = [...evidence.values()].some(
      (e) =>
        e.claimIds.has(cl.id) &&
        e.record.sourceType === "official_filing" &&
        e.record.retrieval === "page" &&
        !e.record.stale,
    );
    if (!freshFiling)
      await searchAndRead(c, cl, filingSites, evidence, budgetLeft, ctx, filingQuery(cl));
  }

  const known = domains.get(cl.authority);
  let check = known ?? cachedOfficialDomain(cl.authority) ?? registryDomain(cl);
  let how = known ? "checked earlier for this story" : check ? "remembered" : "";
  if (!check && isCompany) {
    for (const e of evidence.values()) {
      if (e.record.sourceType !== "official_filing" || e.record.retrieval !== "page") continue;
      check = domainFromFiling(e.text, cl.authority, filedBy(e.text, cl.authority));
      if (check) {
        how = "from the company's filing";
        break;
      }
    }
  }
  if (!check) {
    check = await searchOfficialDomain(cl.authority, cl.authorityWebsite, async (q) =>
      (await searchWeb(q, ctx.tavily, 10)).map((r) => host(r.url)),
    ).catch((e: unknown) => {
      if (e instanceof FetchError && e.kind === "budget") throw e;
      countError(ctx.run, "tavily", e);
      return {
        entity: cl.authority,
        domain: null,
        status: "not_found",
        reason: "Website search failed",
      } as DomainCheck;
    });
    how = "searched";
  }
  domains.set(cl.authority, check);
  note(
    cl,
    isCompany ? "Company website" : "Official website",
    check.status === "validated"
      ? "found"
      : check.reason === "Website search failed"
        ? "failed"
        : "nothing",
    `${check.domain ?? "No official website"}: ${check.reason} (${how})`,
  );
  // Remembered on the company, so later runs (and restarts) don't search for it again.
  if (
    isCompany &&
    check.status === "validated" &&
    check.domain &&
    !cl.registryDomains?.includes(check.domain)
  )
    void rememberCompanyDomain(cl.authority, check.domain).catch((e: unknown) =>
      console.error("remembering company domain failed", e),
    );

  const extra: string[][] = [];
  if (check.domain) extra.push([check.domain]);
  if (MUTUAL_FUND.test(context))
    extra.push(["amfiindia.com", "sebi.gov.in"].filter((d) => d !== check.domain));
  if (isCompany && !indian && US.test(context)) extra.push(["sec.gov"]);
  for (const ds of extra) {
    if (ds.length === 0) continue;
    if (budgetLeft.pages <= 0 || budgetLeft.attempts <= 0) {
      note(cl, siteLabel(ds), "skipped", "This claim's page allowance was used up.");
      continue;
    }
    await searchAndRead(c, cl, ds, evidence, budgetLeft, ctx);
  }
}

/** Index lookups look this far before and after the story's publication time. */
const INDEX_BEFORE_MS = 3 * 24 * 3_600_000;
const INDEX_AFTER_MS = 24 * 3_600_000;
/** Index entries read per claim, best matches first. */
const INDEX_DOCS_PER_CLAIM = 2;
/** Share of an entry's subject words that must appear in the claim or headline. */
const INDEX_MIN_OVERLAP = 0.3;

/**
 * A regulator titles its releases in its own words ("Monetary Policy Statement … Resolution of the
 * Monetary Policy Committee"), not a reporter's ("RBI hikes repo rate"), so the 11 Dec 2026 repo
 * rate story never matched its press release. A regulator claim also wants these words.
 */
const REGULATOR_TERMS: [RegExp, string][] = [
  [
    /\brepo\b|policy rate|\bcrr\b|\bslr\b|\bmpc\b|monetary policy|rate (?:hike|cut)|(?:hikes?|cuts?|raises?|holds?|keeps?) (?:the )?(?:key )?(?:interest )?rates?/i,
    "monetary policy statement resolution committee mpc",
  ],
  [/\bpenalt(?:y|ies)\b|\bfine[sd]?\b|\bpenali[sz]es?\b/i, "imposes monetary penalty"],
  [
    /\bcircular\b|\bframework\b|\bguidelines?\b|\bnorms?\b|\brules?\b/i,
    "circular framework guidelines directions master",
  ],
  [/\bconsultation\b|\bproposes?\b|\bproposal\b/i, "consultation paper"],
  [/\bcancels?\b|\bcancell?ation\b|\blicen[cs]e\b/i, "cancels certificate registration licence"],
  [/\bbars?\b|\bbans?\b|\brestrains?\b|\border\b/i, "order"],
];

export function regulatorTerms(text: string): string {
  return REGULATOR_TERMS.filter(([re]) => re.test(text))
    .map(([, terms]) => terms)
    .join(" ");
}

/** Which official feeds can confirm this claim (exchange feeds only hold entries when enabled). */
function indexSources(cl: Claim): OfficialFeed["source"][] {
  if (/\bsebi\b|securities and exchange board/i.test(cl.authority)) return ["sebi"];
  if (/\brbi\b|reserve bank of india/i.test(cl.authority)) return ["rbi"];
  if (cl.authorityKind === "company" && FILING_TYPES.has(cl.type)) return ["bse", "nse"];
  return [];
}

/**
 * Reads the best-matching official index entries for a claim (same feed, published within days of
 * the story, subject sharing enough words with the claim; a company filing's subject must name the
 * company). True when a current official page was kept for this claim.
 */
async function lookupIndexed(
  c: CandidateReport,
  cl: Claim,
  domains: Map<string, DomainCheck>,
  evidence: Map<string, Evidence>,
  left: { attempts: number; pages: number; snippets: number },
  ctx: Ctx,
): Promise<boolean> {
  // An official story's own document (RBI's, SEBI's, an exchange filing) is read first for every
  // claim, whatever its subject's wording: it is where the story comes from.
  const own = OFFICIAL_PUBLISHERS.has(c.publisher)
    ? await findOfficialDocuments({
        sources: FEED_SOURCES,
        from: new Date(0),
        to: new Date(8.64e15),
        url: c.url,
        limit: 1,
      }).catch(() => [])
    : [];
  const sources: OfficialFeed["source"][] = [
    ...new Set([...indexSources(cl), ...own.map((d) => d.source as OfficialFeed["source"])]),
  ];
  if (sources.length === 0) return false;
  const label = `Official index (${sources.map((x) => x.toUpperCase()).join(", ")})`;
  const storyTime = c.publishedAt ? Date.parse(c.publishedAt) : Date.now();
  const window = {
    sources,
    from: new Date(storyTime - INDEX_BEFORE_MS),
    to: new Date(storyTime + INDEX_AFTER_MS),
  };
  // The exchanges file hundreds of announcements a day, so a company's filing is looked up by its
  // name (its first distinctive word) as well as among the newest entries: the newest 50 alone
  // seldom held it once NSE's announcements feed was indexed (11 Dec 2026).
  const name =
    cl.authorityKind === "company"
      ? normalizeCompany(cl.parentName ?? cl.authority)
          .split(" ")
          .find((w) => w.length >= 3)
      : undefined;
  let docs;
  try {
    const [byName, newest] = await Promise.all([
      name ? findOfficialDocuments({ ...window, words: [name], limit: 50 }) : [],
      findOfficialDocuments({ ...window, limit: 50 }),
    ]);
    docs = [...new Map([...byName, ...newest].map((d) => [d.id, d])).values()];
  } catch (e) {
    countError(ctx.run, "official-index", e);
    note(cl, label, "failed", "The index could not be read.");
    return false;
  }
  const regulator = !sources.includes("bse") && !sources.includes("nse");
  const story = `${cl.text} ${c.headline}`;
  const want = words(regulator ? `${story} ${regulatorTerms(story)}` : story);
  const best = docs
    .map((d) => ({ d, score: overlap(words(d.subject), want) }))
    .filter(
      ({ d, score }) =>
        score >= INDEX_MIN_OVERLAP && (cl.authorityKind !== "company" || namesFor(d.subject, cl)),
    )
    .filter(({ d }) => !own.some((o) => o.id === d.id))
    .sort((a, b) => b.score - a.score)
    // A regulator publishes a few releases a day: one more is cheap (no search) and often the one.
    .slice(0, INDEX_DOCS_PER_CLAIM + (regulator ? 1 : 0));
  best.unshift(...own.map((d) => ({ d, score: 1 })));
  const feedDomains = new Set<string>();
  for (const { d } of best) {
    if (left.pages <= 0 || left.attempts <= 0) break;
    const feed = OFFICIAL_FEEDS.find((f) => f.source === d.source);
    if (!feed) continue;
    feedDomains.add(feed.domain);
    const kept = await readOfficial(
      c,
      cl,
      {
        url: d.url,
        title: d.subject,
        snippet: d.summary,
        publishedAt: d.publishedAt.toISOString(),
      },
      [feed.domain],
      evidence,
      left,
      ctx,
      {
        // The story's own document as read for its claims (or the feed's text), else the index's.
        text: d.text ?? (own.some((o) => o.id === d.id) ? (ownDocText.get(d.url) ?? null) : null),
        save: (text) => cacheDocumentText(d.id, text),
      },
    );
    // The gate accepts a regulator's page as official only on that regulator's own domain.
    if (kept && !feed.exchange && !domains.has(cl.authority))
      domains.set(cl.authority, {
        entity: cl.authority,
        domain: feed.domain,
        status: "validated",
        reason: `Official ${feed.label} feed`,
      });
  }
  const officialHit = () =>
    [...evidence.values()].some(
      (e) =>
        e.claimIds.has(cl.id) &&
        e.record.kind === "primary" &&
        e.record.retrieval === "page" &&
        !e.record.stale &&
        [...feedDomains].some((dom) => isWithinDomain(e.record.publisher, dom)),
    );
  // NSE's filing PDFs refuse our server (403, 21 Dec 2026): a company listed on both exchanges
  // files the same document on BSE, so its copy there is searched for (one search, only then).
  const refused = ctx.run.verifyPass?.refusingHosts ?? [];
  const nseRefused = best.find(({ d }) => d.source === "nse" && refused.includes(host(d.url)))?.d;
  if (!officialHit() && nseRefused && left.attempts > 0 && left.pages > 0) {
    feedDomains.add("bseindia.com");
    await searchAndRead(
      c,
      cl,
      ["bseindia.com"],
      evidence,
      left,
      ctx,
      `${cl.parentName ?? cl.authority} ${nseRefused.subject}`,
    );
  }
  const hit = officialHit();
  note(
    cl,
    label,
    hit ? "found" : "nothing",
    hit
      ? `Matched: ${best.map(({ d }) => d.subject).join(" · ")}`
      : best.length > 0
        ? `${best.length} matching announcement(s), none usable for this claim.`
        : `No matching announcement among ${docs.length} published within 3 days before to 1 day after the story.`,
  );
  return hit;
}

/** Plan label for a site-restricted search. */
function siteLabel(domains: readonly string[]): string {
  return domains.join(",") === EXCHANGES.join(",")
    ? "Exchange filings (BSE, NSE)"
    : `Official site (${domains.join(", ")})`;
}

/** How a company's exchange filing for this kind of claim is titled. */
function filingQuery(cl: Claim): string {
  return cl.type === "earnings"
    ? `${cl.authority} outcome of board meeting financial results quarter ended`
    : cl.type === "ipo"
      ? `${cl.authority} IPO red herring prospectus price band issue`
      : `${cl.authority} intimation disclosure under regulation 30`;
}

/**
 * One restricted search + reading the best results within the claim's attempt/page budget.
 * `query`: a different wording than "<authority> <headline>" (searched once per story too).
 */
async function searchAndRead(
  c: CandidateReport,
  cl: Claim,
  domains: readonly string[],
  evidence: Map<string, Evidence>,
  left: { attempts: number; pages: number; snippets: number },
  ctx: Ctx,
  query = `${cl.authority} ${c.headline}`,
) {
  // One search per story, organisation, site set and wording; later claims reuse its results.
  const key = `${c.id}|${cl.authority.toLowerCase()}|${domains.join(",")}|${query === `${cl.authority} ${c.headline}` ? "" : query}`;
  const label = siteLabel(domains);
  const done = ctx.searched.get(key);
  if (done) {
    for (const url of done) evidence.get(url)?.claimIds.add(cl.id);
    note(
      cl,
      label,
      done.length > 0 ? "found" : "nothing",
      `Same search as an earlier claim ("${query}"): ${done.length} official page(s).`,
    );
    return;
  }
  const found: string[] = [];
  ctx.searched.set(key, found);
  const storyTime = c.publishedAt ? Date.parse(c.publishedAt) : Date.now();
  const staleMs = cl.type === "earnings" ? EARNINGS_STALE_MS : STALE_MS;
  let results;
  try {
    // A dated event: only recent pages (older filings and releases are last year's results).
    const recentOnly = TIME_BOUND.has(cl.type);
    results = await searchOfficial(
      {
        query,
        domains,
        maxResults: 5,
        ...(recentOnly && { timeRange: "month" as const }),
      },
      ctx.tavily,
    );
  } catch (e) {
    if (e instanceof FetchError && e.kind === "budget") throw e;
    c.evidenceSearchFailures++;
    countError(ctx.run, "tavily", e);
    note(cl, label, "failed", `Search failed ("${query}").`);
    return;
  }
  const usable = results
    .filter((r) => {
      try {
        const u = new URL(r.url);
        return (
          u.protocol === "https:" &&
          domains.some((d) => isWithinDomain(u.hostname, d)) &&
          !NOT_EVIDENCE.test(u.pathname) &&
          !NOT_EVIDENCE_HOST.test(u.hostname) &&
          !SKIP.test(u.pathname)
        );
      } catch {
        return false;
      }
    })
    // A page whose own URL dates it far before the story (NSE file names, /oct-2013/ paths) is
    // last year's document: not read, so it doesn't use up the claim's page allowance.
    .filter((r) => {
      const urlDate = dateHint(r.url, null);
      return !(TIME_BOUND.has(cl.type) && urlDate && urlDate.getTime() < storyTime - 2 * staleMs);
    })
    // Newest by URL date first (an exchange search mixes years), then preferred paths.
    .sort(
      (a, b) =>
        (dateHint(b.url, null)?.getTime() ?? 0) - (dateHint(a.url, null)?.getTime() ?? 0) ||
        Number(PREFERRED.test(b.url)) - Number(PREFERRED.test(a.url)),
    );

  for (const r of usable) {
    if (left.pages <= 0 || left.attempts <= 0) break;
    if (await readOfficial(c, cl, r, domains, evidence, left, ctx)) found.push(r.url);
  }
  note(
    cl,
    label,
    found.length > 0 ? "found" : "nothing",
    `"${query}": ${results.length} result(s), ${usable.length} usable, ${found.length} kept.`,
  );
}

type Found = { url: string; title: string; snippet: string; publishedAt: string | null };

/**
 * Reads one official page (a search result or an index entry) within the claim's budget and keeps
 * it as primary evidence; false when it was not kept (another company's filing, a group page that
 * doesn't name the company, or no snippet allowance left). `cached`: text already saved in the
 * official index (null: not read yet) and how to save it once read.
 */
async function readOfficial(
  c: CandidateReport,
  cl: Claim,
  r: Found,
  domains: readonly string[],
  evidence: Map<string, Evidence>,
  left: { attempts: number; pages: number; snippets: number },
  ctx: Ctx,
  cached?: { text: string | null; save: (text: string) => Promise<void> },
): Promise<boolean> {
  const isCompany = cl.authorityKind === "company";
  const storyTime = c.publishedAt ? Date.parse(c.publishedAt) : Date.now();
  const staleMs = cl.type === "earnings" ? EARNINGS_STALE_MS : STALE_MS;
  const existing = evidence.get(r.url);
  if (existing) {
    existing.claimIds.add(cl.id);
    if (existing.record.retrieval === "page") left.pages--;
    return true;
  }
  left.attempts--;
  const isFiling =
    EXCHANGES.some((d) => isWithinDomain(host(r.url), d)) ||
    (isCompany &&
      cl.type === "ipo" &&
      isWithinDomain(host(r.url), SEBI) &&
      SEBI_OFFER_DOC.test(r.url));
  let text = cached?.text ?? null;
  if (text === null) {
    text = await fetchPage(r.url, domains, ctx, ["html", "pdf", "text"], c);
    if (text !== null) await cached?.save(text).catch(() => {});
  }
  text ??= "";
  const page = text.length >= 50;
  // Exchange search often returns other companies' filings: skip those (page or snippet).
  if (isFiling && isCompany) {
    const own = page ? filedFor(text, cl) : namesFor(`${r.title} ${r.snippet}`, cl);
    if (!own) return false;
  }
  // SEBI hosts every company's offer documents, orders and notices: one there is this company's
  // only if it names it (an unread page: its title or snippet). 14 Dec 2026: another issuer's
  // corrigendum and abridged prospectus were shown as Carlsberg India's official sources.
  if (
    isCompany &&
    !isFiling &&
    isWithinDomain(host(r.url), SEBI) &&
    !mentions(page ? text : `${r.title} ${r.snippet}`, cl)
  )
    return false;
  // A company's group domain also hosts its subsidiaries (mahindra.com → Mahindra Holidays): a
  // page there that never names this company exactly is another company's, so it isn't collected
  // (or shown) as this company's official source.
  if (
    isCompany &&
    !isFiling &&
    page &&
    !REGULATOR_HOSTS.some((d) => isWithinDomain(host(r.url), d)) &&
    !namesOrganisationExactly(text, cl.authority)
  )
    return false;
  if (!page && left.snippets <= 0) return false;
  const dated = dateHint(r.url, r.publishedAt, page ? text : "");
  evidence.set(r.url, {
    text: page ? text : r.snippet,
    claimIds: new Set([cl.id]),
    record: {
      id: "",
      kind: "primary",
      sourceType: isFiling
        ? "official_filing"
        : isCompany
          ? "official_company"
          : "government_regulator",
      organisation: cl.authority,
      url: r.url,
      title: r.title,
      publisher: host(r.url),
      publishedAt: r.publishedAt,
      retrieval: page ? "page" : "snippet",
      retrievedAt: new Date().toISOString(),
      excerpt: "",
      stale: TIME_BOUND.has(cl.type) && dated !== null && dated.getTime() < storyTime - staleMs,
    },
  });
  if (page) left.pages--;
  else left.snippets--;
  return true;
}

/** Independent reports a story needs before the second corroboration search is skipped. */
const SECONDARY_ENOUGH = 2;
/** News results read per corroboration search (a basic search costs the same at 3 or 5). */
const SECONDARY_RESULTS = 5;

/**
 * Independent corroboration: the cluster's other reports + a news search by headline, and when that
 * finds fewer than SECONDARY_ENOUGH other publishers, a second search worded from the main claim
 * (headlines are often too short or too catchy to match other outlets). Never verifies.
 */
async function collectSecondary(
  c: CandidateReport,
  material: readonly Pick<Claim, "id" | "text" | "authority">[],
  evidence: Map<string, Evidence>,
  ctx: Ctx,
) {
  const add = (url: string, title: string, text: string, publishedAt: string | null) => {
    if (evidence.has(url) || url === c.url) return;
    evidence.set(url, {
      text,
      claimIds: new Set(material.map((m) => m.id)),
      record: {
        id: "",
        kind: "secondary",
        sourceType: "independent_news",
        organisation: host(url),
        url,
        title,
        publisher: host(url),
        publishedAt,
        retrieval: "snippet",
        retrievedAt: new Date().toISOString(),
        excerpt: "",
      },
    });
  };
  for (const r of c.otherReports) add(r.url, r.title, r.title, r.publishedAt);
  const leadHost = host(c.url);
  const others = () =>
    new Set(
      [...evidence.values()]
        .filter((e) => e.record.kind === "secondary")
        .map((e) => e.record.publisher)
        .filter((h) => h !== leadHost),
    ).size;
  // Only reports of this story: listing and topic pages ("Maruti Suzuki q2 earnings - News") share
  // few words with it.
  const search = async (query: string, match: Set<string>) => {
    try {
      const results = await searchOfficial(
        { query, domains: NEWS_DOMAINS, maxResults: SECONDARY_RESULTS },
        ctx.tavily,
      );
      for (const r of results)
        if (overlap(words(r.title), match) >= SECONDARY_MIN_OVERLAP)
          add(r.url, r.title, `${r.title}\n${r.snippet}`, r.publishedAt);
    } catch (e) {
      if (e instanceof FetchError && e.kind === "budget") throw e;
      c.evidenceSearchFailures++;
      countError(ctx.run, "tavily", e);
    }
  };
  const headline = words(c.headline);
  await search(c.headline, headline);
  const main = material[0];
  if (main && others() < SECONDARY_ENOUGH) {
    const query = `${main.authority} ${main.text}`.slice(0, 300);
    if (query.toLowerCase() !== c.headline.toLowerCase())
      await search(query, new Set([...headline, ...words(main.text)]));
  }
}

const words = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);
/** Share of headline words a search result's title must have to count as a report of the story. */
const SECONDARY_MIN_OVERLAP = 0.3;

function overlap(a: Set<string>, b: Set<string>): number {
  let shared = 0;
  for (const w of a) if (b.has(w)) shared++;
  return shared / Math.max(1, Math.min(a.size, b.size));
}

/**
 * Distinct publishers among secondary evidence, excluding the story's own publisher. Reports
 * whose text is a near copy of another (syndicated wire copy) count once, as do reports crediting
 * the same news agency (five sites running one PTI story are one source); a report crediting the
 * agency the lead story credits (`leadWire`) is the lead's own lineage and doesn't count.
 */
export function independentPublishers(
  items: readonly Evidence[],
  leadPublisher: string,
  leadUrl: string,
  leadWire: string | null = null,
): number {
  const leadHost = host(leadUrl);
  const groups: { wire: string | null; text: Set<string>; publishers: Set<string> }[] = [];
  for (const e of items) {
    if (e.record.kind !== "secondary" || e.record.publisher === leadHost) continue;
    const wire = wireOf(e.text);
    if (wire && wire === leadWire) continue;
    const text = words(e.text);
    const copy = groups.find((g) => (wire && g.wire === wire) || overlap(g.text, text) >= 0.8);
    if (copy) copy.publishers.add(e.record.publisher);
    else groups.push({ wire, text, publishers: new Set([e.record.publisher]) });
  }
  const publishers = new Set<string>();
  for (const g of groups) publishers.add([...g.publishers][0]!); // one per original report
  publishers.delete(leadPublisher);
  return publishers.size;
}

/** Claim types whose deal stage (proposed → completed) is checked against the official text. */
const STAGED_TYPES = new Set([
  "acquisition",
  "partnership",
  "corporate_action",
  "ipo",
  "regulation",
  "pricing",
  "product_launch",
]);

/** The claim's figures plus any amount or percentage in its text that the extractor left out. */
export function figuresToCheck(cl: { text: string; figures: readonly string[] }): string[] {
  const digits = (s: string) => (s.match(/\d[\d,]*(?:\.\d+)?/)?.[0] ?? "").replace(/,/g, "");
  const listed = new Set(cl.figures.map(digits));
  const extra = [...cl.text.matchAll(CLAIM_AMOUNT)]
    .map((m) => m[0].trim())
    .filter((f) => !listed.has(digits(f)));
  return [...cl.figures, ...new Set(extra)];
}

/**
 * THE GATE: the only place claim and story statuses are decided (AI confidence never is).
 *
 * Claim: conflicting_evidence if an official source contradicts it; verified if an
 * authoritative page/PDF (the authority's validated domain, or an exchange filing filed by the
 * company; not stale) supports it AND every figure and the deal stage appear in that text;
 * partially_verified if supported only by snippets, secondary news, another organisation's page,
 * a stale page, or with a figure/stage missing; otherwise unverified.
 *
 * Story roll-up (key claims only: decidesStory; supporting claims are judged but don't count): any conflicting → conflicting_evidence;
 * all verified → verified; any verified/partial → partially_verified; else unverified.
 * Output that is unparseable or references unknown ids → verification_failed.
 *
 * Figures and the stage are checked in the passage the matcher judged (`excerpts`), not anywhere in
 * the document. Every amount and percentage written in the claim is checked, also when the
 * extractor left it out of `figures`. The stage is checked only for deals and corporate actions.
 * The reporting basis (standalone/consolidated) and period (quarter, half-year, nine months, year)
 * must not differ from the passage's. A percent change the passage doesn't print must compute from
 * its figures in the claim's direction and, when the claim states YoY/QoQ, from that column.
 * conflicting_evidence also when the official passage itself states the opposite (movementCheck):
 * a fall for a rise, a loss for a profit, the other comparison basis.
 */
export function gate(
  c: CandidateReport,
  material: readonly Claim[],
  items: readonly Evidence[],
  links: readonly EvidenceLink[],
  domains: Map<string, DomainCheck>,
  excerpts?: ReadonlyMap<string, string>,
) {
  const byId = new Map(items.map((e) => [e.record.id, e]));
  const claimIds = new Set(material.map((m) => m.id));
  // A link to a claim or evidence id the matcher wasn't given is dropped, not fatal: one wrong id
  // used to fail the whole story. Only an answer with no usable link at all fails it.
  const valid = links.filter((l) => claimIds.has(l.claimId) && byId.has(l.evidenceId));
  if (links.length > 0 && valid.length === 0) {
    for (const a of c.claims) if (decidesStory(a)) a.status = "verification_failed";
    c.claimCounts = countClaims(c.claims);
    c.status = "verification_failed";
    c.statusReason = `The AI matching output referenced unknown claims or evidence. ${NOT_FALSE}`;
    return;
  }

  for (const cl of material) {
    const a = c.claims.find((x) => x.id === cl.id)!;
    const mine = valid.filter((l) => l.claimId === cl.id);
    const authDomain = domains.get(cl.authority)?.domain ?? null;
    // A regulator's or exchange's own domain speaks for it; a company's group domain hosts its
    // subsidiaries too, so the page must name the company exactly.
    const knownAuthority = knownAuthorityDomain(cl.authority) !== null;
    const official = (e: Evidence) =>
      e.record.kind === "primary" &&
      e.record.retrieval === "page" &&
      ((authDomain !== null &&
        isWithinDomain(e.record.publisher, authDomain) &&
        (knownAuthority || namesOrganisationExactly(e.text, cl.authority))) ||
        (e.record.sourceType === "official_filing" &&
          cl.authorityKind === "company" &&
          filedFor(e.text, cl)));
    const supports = mine.filter((l) => l.relation === "supports");
    // An old document (e.g. last year's results) cannot contradict a new event.
    const contradiction = mine.find((l) => {
      const ev = byId.get(l.evidenceId)!.record;
      return l.relation === "contradicts" && ev.kind === "primary" && !ev.stale;
    });
    const authSupport = supports.filter((l) => official(byId.get(l.evidenceId)!));
    const fresh = authSupport.filter((l) => !byId.get(l.evidenceId)!.record.stale);
    const figures = figuresToCheck(cl);
    const checks = fresh.map((l) => {
      const text = excerpts?.get(l.evidenceId) ?? byId.get(l.evidenceId)!.text;
      const movement = movementCheck(cl.text, figures, text);
      const results: CalculationCheck[] = [
        ...figures.map((f) => {
          const r = checkFigure(f, text, figures, cl.text);
          return { check: "figure" as const, subject: f, passed: r.found, note: r.note };
        }),
        ...(STAGED_TYPES.has(cl.type)
          ? [
              {
                check: "stage" as const,
                subject: cl.stage,
                ...outcome(stageSupported(cl.stage, text)),
              },
            ]
          : []),
        {
          check: "basis_period",
          subject: "reporting basis and period",
          ...outcome(basisAndPeriod(cl.text, text)),
        },
        { check: "direction", subject: "direction and comparison", ...outcome(movement) },
        ...(claimsOrder(cl.text)
          ? [
              {
                check: "order_type" as const,
                subject: "order vs letter of intent",
                ...outcome(orderFirmness(cl.text, text)),
              },
            ]
          : []),
      ];
      const missing = results
        .filter((r) => r.check === "figure" && !r.passed)
        .map((r) => r.subject);
      const notes = results.filter((r) => !r.passed).map((r) => r.note);
      return {
        link: l,
        notes,
        missing,
        results,
        contradicted: movement.contradicts ? movement.note : null,
      };
    });
    // The official text itself states the opposite (a fall for a rise, a loss for a profit, the
    // other comparison basis): decided by code, whatever the model's link says.
    const stated = checks.find((x) => x.contradicted);
    const full = checks.find((x) => x.notes.length === 0);
    // Figures that no official passage confirmed although the source otherwise supports the claim:
    // drafts and articles may not print them (a filing that has the data but not this number
    // contradicts it, e.g. a reporter's miscomputed percentage).
    a.unconfirmedFigures = full
      ? []
      : figures.filter((f) => checks.length > 0 && checks.every((x) => x.missing.includes(f)));
    // The checks behind the status: the contradicting passage, else the confirming one, else the
    // official passage that came closest (fewest failed checks).
    const shown = stated ?? full ?? [...checks].sort((x, y) => x.notes.length - y.notes.length)[0];
    if (shown)
      a.calculations = {
        evidenceUrl: byId.get(shown.link.evidenceId)!.record.url,
        results: shown.results,
      };
    else delete a.calculations;

    a.links = mine.map((l) => ({ evidenceId: l.evidenceId, relation: l.relation }));
    a.evidenceUrls = mine
      .filter((l) => l.relation !== "does_not_establish")
      .map((l) => byId.get(l.evidenceId)!.record.url);
    a.gaps = [...new Set(mine.map((l) => l.unconfirmed.trim()).filter(Boolean))].join(" ");

    let status: ClaimStatus;
    let why: string;
    if (contradiction) {
      status = "conflicting_evidence";
      why = `An official source contradicts it: ${contradiction.explanation}`;
    } else if (stated) {
      status = "conflicting_evidence";
      why = `The official source contradicts it: ${stated.contradicted}.`;
    } else if (full) {
      status = "verified";
      why = `Confirmed by ${cl.authority}'s official source, figures and dates included: ${full.link.explanation}`;
    } else if (checks.length > 0) {
      status = "partially_verified";
      why = `The official source supports it, but ${[...new Set(checks.flatMap((x) => x.notes))].join("; ")}.`;
    } else if (authSupport.length > 0) {
      status = "partially_verified";
      why = "Only an older official document supports it; it cannot confirm this new event.";
    } else if (supports.length > 0) {
      const ev = byId.get(supports[0]!.evidenceId)!;
      status = "partially_verified";
      why =
        ev.record.kind === "secondary"
          ? `Only independent news reports support it (${c.independentSources} independent publisher(s)), not an official source.`
          : ev.record.retrieval === "snippet"
            ? "Only a search snippet of an official source supports it; the page could not be read."
            : `Supported by an official page that is not ${cl.authority}'s own.`;
    } else {
      status = "unverified";
      why =
        cl.basis === "attributed"
          ? `The story attributes this claim to someone; no retrieved official source confirms it. Report it as attributed, not as fact. ${NOT_FALSE}`
          : `No retrieved evidence establishes this claim. ${NOT_FALSE}`;
    }
    a.status = status;
    a.explanation = why;
  }

  c.claimCounts = countClaims(c.claims);
  rollUp(c);
}

/** A check result as passed/note. */
const outcome = (r: { found: boolean; note: string }) => ({ passed: r.found, note: r.note });

/** Story status from its material claims (documented on gate()). */
export function rollUp(c: CandidateReport) {
  const statuses = c.claims.filter(decidesStory).map((a) => a.status);
  const verified = statuses.filter((s) => s === "verified").length;
  if (statuses.includes("conflicting_evidence")) {
    c.status = "conflicting_evidence";
    c.statusReason =
      "An official source contradicts at least one material claim. Kept for editors.";
  } else if (statuses.length > 0 && verified === statuses.length) {
    c.status = "verified";
    c.statusReason = `All ${statuses.length} key claim(s) confirmed by official sources, figures included.`;
  } else if (statuses.some((s) => s === "verified" || s === "partially_verified")) {
    c.status = "partially_verified";
    const high = c.claims.filter((a) => decidesStory(a) && a.materiality === "high");
    c.statusReason =
      high.length > 0 && high.every((a) => a.status === "verified")
        ? `Core verified: all ${high.length} high-importance claim(s) confirmed by official sources, figures included; ${statuses.length - verified} supporting claim(s) only partly supported.`
        : `${verified} of ${statuses.length} key claim(s) fully verified; the rest have only partial support.`;
  } else {
    c.status = "unverified";
    c.statusReason = `No key claim could be established from retrieved evidence. ${NOT_FALSE}`;
  }
  const { score, reasons } = verificationScore(c);
  c.verificationScore = score;
  c.verificationScoreReasons = reasons;
}

function countClaims(claims: readonly ClaimAssessment[]): Record<ClaimStatus, number> {
  const counts: Record<ClaimStatus, number> = {
    verified: 0,
    partially_verified: 0,
    conflicting_evidence: 0,
    unverified: 0,
    verification_failed: 0,
  };
  for (const a of claims) if (decidesStory(a)) counts[a.status]++;
  return counts;
}

/** Finalises a story with no claims to check or no evidence. */
function finish(c: CandidateReport, reason: string) {
  c.claimCounts = countClaims(c.claims);
  c.status = "unverified";
  c.statusReason = `${reason} ${NOT_FALSE}`;
  c.verificationScore = 0;
  c.verificationScoreReasons = [];
}
