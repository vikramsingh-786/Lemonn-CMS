/**
 * Contract between the research API and the dashboard. Client-safe: types and constants only.
 * A run is started with POST /api/research and polled with GET /api/research/[runId].
 */

/**
 * Drafts per run: at most 5, the top of the draft queue (verified first, then the most trending),
 * and at least DRAFT_MIN aimed for. 10 until Dec 2026, then 8; 5 since 14 Dec 2026, a steady
 * daily volume for a new news section (Google's scaled content abuse policy).
 */
export const DRAFT_TARGET = 5;
/**
 * Claims that are searched for and decide a story's status: the headline's news and the next 2
 * most important facts (forecasts excluded). Until Dec 2026 every material claim (up to 6) had to be verified, so one
 * background figure (last year's profit) held the whole story and used its searches.
 */
export const KEY_CLAIMS = 3;
/** Stories queued beyond DRAFT_TARGET: drafted only when a queued story's draft fails. */
export const DRAFT_BACKUPS = 3;
/**
 * Drafts aimed for every run (5 until Dec 2026): until this many can be drafted, verification goes
 * on down the list even when nothing checked so far passed, and on official stories (which need no
 * web search) after the run's searches are used. Never reached by lowering the bar: unverified
 * stories are never drafted.
 */
export const DRAFT_MIN = 4;

export type RunStage =
  | "discovering"
  | "expanding"
  | "ranking"
  | "processing"
  | "drafting"
  | "completed"
  | "failed"
  /** Stopped by an editor: finished work is kept, nothing more runs. */
  | "cancelled";

/** The pipeline step the server most recently started (for live step display). */
export type PipelineStep = "discover" | "rank" | "evidence" | "verify" | "draft";

export type CandidateStatus =
  | "queued"
  | "pending_evidence"
  | "verifying"
  | "verified"
  | "partially_verified"
  | "conflicting_evidence"
  | "unverified"
  | "verification_failed"
  | "irrelevant"
  /** Same event as a story already drafted (this run or an earlier one): not checked further. */
  | "already_covered"
  | "not_processed";

/**
 * Decided by application code (the gate), never by the AI:
 * verified = official page/PDF of the responsible organisation supports it and contains every figure;
 * partially_verified = only secondary/snippet support, wrong organisation, or a figure not found;
 * conflicting_evidence = credible evidence contradicts it; unverified = nothing establishes it
 * (never means false); verification_failed = a provider failed or AI output was unusable.
 */
export type ClaimStatus =
  "verified" | "partially_verified" | "conflicting_evidence" | "unverified" | "verification_failed";
export type Materiality = "high" | "medium" | "low";

export type EvidenceKind = "primary" | "secondary";

export type EvidenceSourceType =
  "official_filing" | "official_company" | "government_regulator" | "independent_news";

export type EvidenceRecord = {
  id: string;
  /** primary = official source; secondary = independent news (never enough to verify). */
  kind: EvidenceKind;
  sourceType: EvidenceSourceType;
  /** Organisation the evidence is about/from (the claim's authority for official sources). */
  organisation: string;
  url: string;
  title: string;
  /** Hostname without www. */
  publisher: string;
  /** Tavily's estimate, when provided. */
  publishedAt: string | null;
  /** page = fetched page/PDF text; snippet = search snippet only. */
  retrieval: "page" | "snippet";
  retrievedAt: string;
  /** ≤300 chars of retrieved text (never generated). Full text stays on the server. */
  excerpt: string;
  /** Official source dated well before the story: it cannot confirm a new event. */
  stale?: boolean;
};

export type ClaimType =
  | "earnings"
  | "product_launch"
  | "partnership"
  | "acquisition"
  | "regulation"
  | "leadership_change"
  | "pricing"
  | "ipo"
  | "corporate_action"
  | "macro"
  | "market_movement"
  | "other";

export type DealStage =
  "proposed" | "announced" | "approved" | "completed" | "cancelled" | "not_applicable";

export type EvidenceRelation = "supports" | "contradicts" | "does_not_establish";

/**
 * How the story states a claim: as its own fact, attributed to someone ("the company said"), as a
 * forecast (guidance, expected), or as an opinion (analyst views; not checked).
 */
export type ClaimBasis = "fact" | "attributed" | "forecast" | "opinion";

/** One place verification looked for a claim's official evidence, and what came of it. */
export type SearchStep = {
  /** E.g. "Official index (SEBI)", "Exchange filings (BSE, NSE)", "Company website". */
  source: string;
  outcome: "found" | "nothing" | "failed" | "skipped";
  detail: string;
};

/**
 * A warning for editors about the story as a whole, decided by application code. Warnings don't
 * change statuses; they say what to check or how to word the article.
 */
export type StoryFlag = {
  kind:
    | "old_news"
    | "headline_figure"
    | "headline_superlative"
    | "attributed_only"
    | "order_not_confirmed";
  note: string;
};

/** A deterministic check (application code, not the AI) of a claim against an official passage. */
export type CalculationCheck = {
  check: "figure" | "stage" | "basis_period" | "direction" | "order_type";
  /** The figure, stage or aspect checked. */
  subject: string;
  passed: boolean;
  note: string;
};

export type ClaimAssessment = {
  id: string;
  claim: string;
  type: ClaimType;
  status: ClaimStatus;
  materiality: Materiality;
  /** The one organisation that can confirm the claim. */
  authority: string;
  /** What kind of organisation the authority is (absent in older runs). */
  authorityKind?: "company" | "regulator" | "government" | "exchange" | "other";
  /** The listed parent that files for this (unlisted) subsidiary, from the company list. */
  parentName?: string | null;
  /** Numbers/dates as written in the story; all must appear in the official text to verify. */
  figures: string[];
  /** Deal stage the claim asserts (proposed … completed); checked against the official text. */
  stage: DealStage;
  links: { evidenceId: string; relation: EvidenceRelation }[];
  evidenceUrls: string[];
  explanation: string;
  gaps: string;
  /**
   * Figures of the claim that the official source supporting it does not contain (e.g. a
   * reporter's miscomputed percentage). Drafts and articles may not state them. Absent in older runs.
   */
  unconfirmedFigures?: string[];
  /** Absent in older runs. */
  basis?: ClaimBasis;
  /**
   * A supporting detail beyond the KEY_CLAIMS that decide the story: no searches of its own, only
   * matched against the evidence the key claims' searches found; its status doesn't count towards
   * the story's. Drafts use it as usual by its own status. Absent in older runs (all decided then).
   */
  supporting?: true;
  /** When the event happened, as the story writes it ("October 28", "Q2 FY27"); "" if not stated. */
  eventDate?: string;
  /** Where verification looked for official evidence, in order. */
  searchPlan?: SearchStep[];
  /** The checks run against the official passage that decided the status (none: no such passage). */
  calculations?: { evidenceUrl: string; results: CalculationCheck[] };
};

export type OfficialSourceCheck = {
  entity: string;
  domain: string | null;
  status: "validated" | "rejected" | "not_found";
  reason: string;
};

export type CandidateReport = {
  id: string;
  rank: number;
  headline: string;
  url: string;
  publisher: string;
  /** Tavily's publication-date estimate for the original report. */
  publishedAt: string | null;
  /** Other reports of the same story, each with its own title (figures may differ). */
  otherReports: { url: string; title: string; publisher: string; publishedAt: string | null }[];
  status: CandidateStatus;
  /** Why the gate reached this status (deterministic, from application code). */
  statusReason: string;
  primaryEvidenceFound: boolean;
  claims: ClaimAssessment[];
  claimCounts: Record<ClaimStatus, number>;
  evidence: EvidenceRecord[];
  evidenceSearchFailures: number;
  draftId: string | null;
  /** Step 4 rank score (rules, plus Gemini when screened). */
  score: number;
  /** Each score contribution, e.g. "recency +3 (2h old)". */
  rankReasons: string[];
  /** Union of the cluster's topics. */
  topics: string[];
  screenedBy: "rules" | "rules+gemini";
  /** Gemini screen: core fact is an official announcement (undefined when not screened). */
  verifiable?: boolean;
  /**
   * The organisation the story is about, from the Gemini screen (Step 4): names the story for the
   * trending lookup before verification, when its claims aren't extracted yet.
   */
  subject?: { name: string; kind: "company" | "regulator" | "government" | "exchange" | "other" };
  /** Step 5: entities the story is about and the official domains checked for them. */
  entities: string[];
  officialSources: OfficialSourceCheck[];
  /** Distinct publishers among secondary evidence after merging copies of the same report. */
  independentSources: number;
  /** Evidence + claim strength (null until verified); decides the draft queue order. */
  verificationScore: number | null;
  verificationScoreReasons: string[];
  /**
   * Who the story credits as its source (a wire agency, a company release, an exchange filing), as
   * the story says it; "" when it credits no one. The discovery publisher is `publisher`.
   */
  originalSource?: string;
  /** Pages this story's verification could not read (reason: URL). Absent in older runs. */
  retrievalFailures?: string[];
  /** Warnings for editors (old news, headline beyond the source…). Absent in older runs. */
  flags?: StoryFlag[];
  /** The event it reports ("tvs motor|earnings", event.ts eventKeys); empty when unknown. */
  eventKeys?: string[];
  /** Why this checked story is not drafted despite verified claims (event.ts draftBlock). */
  draftBlock?: string | null;
  /**
   * The story in this run whose event this one repeats (marked already covered, or dropped by the
   * AI duplicate check): if that story's draft fails, this one is released to be drafted instead.
   */
  coveredBy?: string;
  /**
   * Set aside before verification by the AI duplicate check (verify-dedup.ts): the story in this
   * run reporting the same event, verified instead. If that one can't be drafted, this one is
   * queued for verification again.
   */
  aiDuplicateOf?: string;
  /** The AI duplicate check before drafting has seen this story (draft-dedup.ts). */
  dedupChecked?: boolean;
  /**
   * How much the story is trending, measured just before drafting (trending.ts): publishers on
   * Google News India in the last day (null when Google couldn't be asked), whether it is among
   * India's daily Google Trends searches, and the score the draft queue orders by.
   */
  trend?: { googlePublishers: number | null; googleTrends: boolean; score: number };
};

/** A story chosen for drafting (Step 6), best evidence first; at most DRAFT_TARGET. */
export type DraftQueueItem = {
  candidateId: string;
  rank: number;
  headline: string;
  verificationScore: number;
  readiness: DraftReadiness;
  reason: string;
  /** Why drafting this story failed or was skipped (absent when drafted or not tried yet). */
  draftError?: string;
  /** Other checked stories about the same event, not drafted again (absent in older runs). */
  sameStory?: { candidateId: string; headline: string; publisher: string }[];
  /** The story's trending score (CandidateReport.trend), once measured before drafting. */
  trend?: number;
};

export type ExclusionReason =
  | "timestamp_unverified"
  | "future_dated"
  | "out_of_window"
  | "not_an_article"
  | "irrelevant"
  /** An earlier run already took it through verification (seen-stories.ts). */
  | "seen_earlier";

/** A discovered story dropped in Step 4, with why. Untrusted text: render as plain text. */
export type ExcludedItem = {
  url: string;
  title: string;
  publisher: string;
  reason: ExclusionReason;
  detail: string;
};

export type DraftReadiness = "ready_for_review" | "needs_recheck";

export type ResearchDraft = {
  id: string;
  candidateId: string;
  headline: string;
  summary: string;
  body: string;
  seoTitle: string;
  seoDescription: string;
  originalUrl: string;
  publisher: string;
  /** Tavily's estimate for the original report. */
  sourcePublishedAt: string | null;
  officialEvidenceUrls: string[];
  secondaryEvidenceUrls: string[];
  verificationStatus: "verified" | "partially_verified";
  /** One of the 8 discovery topics. */
  category: string;
  tags: string[];
  /** Each verified claim the draft relies on → its official evidence URLs (from our records only). */
  claimEvidence: { claim: string; evidenceUrls: string[] }[];
  /** Material claims not verified (and gaps of verified ones): must not appear as fact. */
  missingEvidenceWarnings: string[];
  /** Deterministic checks run by application code; readiness depends on them. */
  checks: DraftCheck[];
  readiness: DraftReadiness;
  readinessReason: string;
  model: string;
  createdAt: string;
  researchedAt: string;
};

export type DraftCheck = {
  check:
    | "figures"
    | "claim_ids"
    | "no_copying"
    | "no_advice"
    | "no_hype"
    | "traceable"
    | "attributed"
    | "lengths";
  passed: boolean;
  note: string;
  /**
   * What failed, word for word, so the editor can find it in the text: the figures, the copied
   * words (lower case, punctuation dropped), the advice or hype words, the whole sentences. Only on
   * a failed check; absent on checks saved before it existed (the editor then reads the note).
   */
  items?: string[];
};

/** official: a regulator's or exchange's own feed (official-discovery.ts). */
export type DiscoveryMethod = "sitemap" | "tavily" | "official";

/** A story discovery dropped as off-topic (no topic matched). Untrusted text: render as plain text. */
export type OffTopicItem = {
  url: string;
  title: string;
  publisher: string;
  publishedAt: string | null;
};

/** A story found in Step 3 (discovery). Title and snippet are untrusted text: render as plain text. */
export type DiscoveredItem = {
  url: string;
  title: string;
  /** Sitemap keywords or Tavily excerpt; may be empty. */
  snippet: string;
  /** UTC ISO; null when the provider gave no parseable date (never estimated). */
  publishedAt: string | null;
  sourceId: string;
  publisher: string;
  method: DiscoveryMethod;
  topics: string[];
};

export type SourceCoverage = {
  sourceId: string;
  name: string;
  domain: string;
  status: "ok" | "no_results" | "failed";
  /** Method that produced the results (Tavily when a sitemap failed); null before it ran. */
  method: DiscoveryMethod | null;
  /** Items inside the 24h window (undated Tavily results included). */
  inWindow: number;
  /** Items dropped because no topic matched. */
  offTopic: number;
  /** Items kept (max per source applies). */
  kept: number;
  message?: string;
};

export type RunCounts = {
  resultsFound: number;
  excludedUndated: number;
  excludedStale: number;
  duplicatesRemoved: number;
  /** Candidates beyond each publisher's top RANK_CONFIG.perSourceCap (absent in older runs). */
  belowSourceCap?: number;
  /** Stories skipped because an earlier run handled them (absent in older runs). */
  seenEarlier?: number;
  /** Claims confirmed from the official document index, with no web search (absent in older runs). */
  officialIndexHits?: number;
  uniqueCandidates: number;
  processed: number;
  verified: number;
  held: number;
  drafts: number;
  notProcessed: number;
  searchesUsed: number;
  aiCallsUsed: number;
  /** Step 5 page/PDF fetches through safe-fetch. */
  pagesAttempted: number;
  pagesFetched: number;
  pagesBlocked: number;
  /** Candidates Google News showed when ranking (trending points; absent in older runs). */
  trendingOnGoogle?: number;
  /** Stories measured on Google News before verification (trending.ts); absent in older runs. */
  trendMeasured?: number;
};

export type ResearchRun = {
  runId: string;
  /** Name of the account that started the run (absent for runs from before accounts). */
  startedBy?: string;
  /**
   * A test run (Settings → Schedule → Send a test run, test-run.ts): sample drafts made with no
   * provider calls, to try the Telegram and WordPress flow. The autopilot makes no banner for its
   * articles and sends them to WordPress as drafts only; it isn't the "previous run" for freshness.
   */
  test?: true;
  /** Account id of the owner: only they continue, retry or cancel the run (admins may cancel). */
  startedById?: string;
  /** Source ids chosen for this run; the discovery step reads them. */
  sourceIds: string[];
  /** Verification pass in progress, kept between step requests (budgets and time count from its start). */
  verifyPass?: {
    startedAt: string;
    searchesAtStart: number;
    aiCallsAtStart: number;
    /** Extra stories verified because fewer than DRAFT_MIN met the evidence bar. */
    extra: number;
    stopReason: string | null;
    /**
     * The searches counter this pass may reach (run.counts.searchesUsed), from its share of the
     * monthly Tavily budget (TAVILY_MONTHLY_LIMIT); unset: no monthly cap.
     */
    tavilyCap?: number;
    /** Why Tavily searches stopped for this pass (the plan's limit, or the monthly budget). */
    tavilyOut?: string;
    /** Searches one story may use: an even share of the pass's budget (storySearchCap). */
    storyCap?: number;
    /** The AI duplicate check before verification (verify-dedup.ts) is still to run this pass. */
    dedupPending?: boolean;
    /** Hosts that timed out this pass: not read again until the next pass (verify.ts fetchPage). */
    slowHosts?: string[];
    /**
     * Hosts that refused us this pass (403, 401, a redirect loop): not read again until the next
     * pass (verify.ts fetchPage). NSE's filing PDFs refuse our server: BSE's copy is searched.
     */
    refusingHosts?: string[];
  };
  /**
   * Identity of each stage's current pass for the operation journal (OperationResult): saved before
   * the first provider call, so a retried step reuses its completed calls; a new pass (an editor's
   * retry or resume) starts with none.
   */
  passIds?: Partial<Record<"discover" | "rank" | "verify" | "draft", string>>;
  /** Drafting pass in progress, kept between step requests. */
  draftPass?: { startedAt: string; aiCallsAtStart: number; stopReason: string | null };
  /**
   * Discovery reads start to end (24 h). freshFrom: stories published from then on (since about the
   * previous scheduled run, freshness.ts) come first at every step; absent on older runs.
   */
  window: { start: string; end: string; freshFrom?: string };
  stage: RunStage;
  /** Step currently being worked on; null when the run has finished. */
  currentStep: PipelineStep | null;
  /** Human-readable current activity, e.g. "Verifying 3 of 12". */
  stageDetail: string;
  startedAt: string;
  finishedAt: string | null;
  draftTarget: number;
  coverage: SourceCoverage[];
  /** Discovered stories on the 7 topics, newest first. */
  items: DiscoveredItem[];
  /** Kept items per topic name (an item can count under several topics). */
  topicCounts: Record<string, number>;
  /** Stories dropped while cleaning/ranking (Step 4). */
  excluded: ExcludedItem[];
  /** Step 5 output: best-evidenced stories to draft, at most DRAFT_TARGET. */
  draftQueue: DraftQueueItem[];
  /** Events (eventKeys) drafted by earlier runs in the last few days, read when verification starts. */
  draftedEvents?: string[];
  counts: RunCounts;
  candidates: CandidateReport[];
  drafts: ResearchDraft[];
  warnings: string[];
  /** Provider failures by category, e.g. { "gemini:timeout": 2 }. */
  errorCounts: Record<string, number>;
  /** First failed page fetches as "reason: URL" (public URLs only; absent in older runs). */
  fetchFailures?: string[];
  /** Pages refused to our server (403 and the like), by site ("moneycontrol.com": 20). */
  blockedHosts?: Record<string, number>;
  timings: { stage: string; ms: number }[];
  /** Why fewer than DRAFT_TARGET drafts were produced (empty when the target was met). */
  shortfallReasons: string[];
  error: { code: ResearchErrorCode; message: string } | null;
};

export type ResearchErrorCode =
  | "invalid_request"
  | "not_configured"
  | "busy"
  | "not_found"
  | "provider_auth"
  | "provider_quota"
  | "provider_rate_limited"
  | "provider_timeout"
  | "provider_unavailable"
  | "ai_invalid_output"
  | "internal_error"
  | "unauthorized"
  | "forbidden";

export type ApiErrorBody = {
  error: {
    code: ResearchErrorCode | "source_limit" | "invalid_source" | "duplicate_source";
    message: string;
    retryable: boolean;
  };
  /** With "busy" on start: the run already in progress, so the page can show it instead. */
  runId?: string;
};

export type StartRunResponse = { runId: string };

/** GET /api/research: the run in progress (if any) and the most recent run. */
export type CurrentRunResponse = { activeRunId: string | null; latestRunId: string | null };

/** Source as shown on the dashboard (from DEFAULT_SOURCES). */
export type ConfiguredSource = {
  id: string;
  name: string;
  url: string;
  domain: string;
  enabled: boolean;
  note?: string;
  /** No news sitemap: discovery spends a paid Tavily search on it (scheduled runs need a Tavily key). */
  paidSearch: boolean;
};

/** The claim counts towards the story's status: material and one of its key claims. */
export const decidesStory = (a: Pick<ClaimAssessment, "materiality" | "supporting">) =>
  a.materiality !== "low" && !a.supporting;
