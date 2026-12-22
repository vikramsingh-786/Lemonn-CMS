import "server-only";
import { randomUUID } from "node:crypto";
import { createRun } from "./run-store";
import { TOPICS } from "./topics";
import type { CandidateReport, ResearchDraft, ResearchRun } from "./types";

/**
 * A test run (Settings → Schedule → Send a test run): a finished run with three sample drafts,
 * made with no provider calls (no discovery, Gemini or Tavily), so the Telegram list, choosing,
 * the autopilot's spacing and the WordPress send can be tried for free. Its drafts say [TEST], are
 * in the fixed format and pass the checks that block approval; the autopilot runs no Fix with AI
 * and makes no banner for them, and sends them to WordPress like real ones (WORDPRESS_POST_STATUS;
 * since 22 Dec 2026, live with publish), so the whole flow can be tried (autopilot.ts).
 * Cleanup deletes it like any run.
 */

const SAMPLES = [
  {
    headline: "[TEST] Sample company reports quarterly results",
    category: "Company announcements",
    company: "Sample Industries Limited",
  },
  {
    headline: "[TEST] Sample regulator issues a consultation paper",
    category: "Regulatory news",
    company: "the sample regulator",
  },
  {
    headline: "[TEST] Sample fund house launches a new scheme",
    category: "Funds and investments",
    company: "Sample Asset Management",
  },
] as const;

/** A body in the fixed format (body-format.ts): every section filled, five answered FAQs. */
function sampleBody(subject: string): string {
  const line = `This is a test article about ${subject}, made by the CMS to try the publishing flow.`;
  const para = `${line} It contains no real news and can be deleted from WordPress after the test.`;
  const sections = [
    "What happened",
    "Background",
    "Why it matters",
    "What it means for investors",
    "What's next",
  ];
  const keyDetails = [
    "- Purpose: This article checks the Telegram and WordPress flow.",
    "- Source: It was written by the CMS, not by a reporter.",
    "- Status: It is saved in WordPress as a draft, never published.",
  ].join("\n");
  const takeaways = ["one", "two", "three", "four", "five"]
    .map((n) => `- Test point ${n}: ${line}`)
    .join("\n");
  const faqs = [
    "Is this real news?",
    "Why was it made?",
    "Where does it go?",
    "Will it be published?",
    "Can it be deleted?",
  ]
    .map((q) => `### ${q}\n\n${para}`)
    .join("\n\n");
  return [
    para,
    `## ${sections[0]}\n\n${para}`,
    `## Key details\n\n${keyDetails}`,
    ...sections.slice(1).map((h) => `## ${h}\n\n${para}`),
    `## Key takeaways\n\n${takeaways}`,
    `## FAQs\n\n${faqs}`,
  ].join("\n\n");
}

function sampleCandidate(id: string, headline: string, topic: string, at: string): CandidateReport {
  return {
    id,
    rank: 1,
    headline,
    url: "https://example.com/lemonn-cms-test",
    publisher: "Lemonn CMS test",
    publishedAt: at,
    otherReports: [],
    status: "verified",
    statusReason: "A sample story of a test run.",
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
    draftId: `${id}-draft`,
    score: 0,
    rankReasons: [],
    topics: [topic],
    screenedBy: "rules",
    entities: [],
    officialSources: [],
    independentSources: 0,
    verificationScore: null,
    verificationScoreReasons: [],
  };
}

/** The test run, not yet saved. */
export function buildTestRun(
  startedBy: string,
  startedById?: string,
  now = new Date(),
): ResearchRun {
  const at = now.toISOString();
  const candidates: CandidateReport[] = [];
  const drafts: ResearchDraft[] = [];
  for (const [i, s] of SAMPLES.entries()) {
    const id = `test-${i + 1}-${randomUUID().slice(0, 8)}`;
    candidates.push(sampleCandidate(id, s.headline, s.category, at));
    drafts.push({
      id: `${id}-draft`,
      candidateId: id,
      headline: s.headline,
      summary: `A test article about ${s.company}, made by the CMS to try the publishing flow.`,
      body: sampleBody(s.company),
      seoTitle: s.headline,
      seoDescription: `A test article about ${s.company}, made by the CMS to try the publishing flow.`,
      originalUrl: "https://example.com/lemonn-cms-test",
      publisher: "Lemonn CMS test",
      sourcePublishedAt: at,
      officialEvidenceUrls: [],
      secondaryEvidenceUrls: [],
      verificationStatus: "verified",
      category: s.category,
      tags: ["test", "lemonn cms"],
      claimEvidence: [],
      missingEvidenceWarnings: [],
      checks: [],
      readiness: "ready_for_review",
      readinessReason: "A sample draft of a test run.",
      model: "none (test run)",
      createdAt: at,
      researchedAt: at,
    });
  }
  return {
    runId: randomUUID(),
    startedBy,
    ...(startedById && { startedById }),
    test: true,
    sourceIds: [],
    window: { start: at, end: at },
    stage: "completed",
    currentStep: null,
    stageDetail: "Test run: three sample drafts, no provider calls.",
    startedAt: at,
    finishedAt: at,
    draftTarget: SAMPLES.length,
    coverage: [],
    items: [],
    excluded: [],
    draftQueue: [],
    topicCounts: Object.fromEntries(TOPICS.map((t) => [t.name, 0])),
    counts: {
      resultsFound: 0,
      excludedUndated: 0,
      excludedStale: 0,
      duplicatesRemoved: 0,
      uniqueCandidates: SAMPLES.length,
      processed: SAMPLES.length,
      verified: SAMPLES.length,
      held: 0,
      drafts: SAMPLES.length,
      notProcessed: 0,
      searchesUsed: 0,
      aiCallsUsed: 0,
      pagesAttempted: 0,
      pagesFetched: 0,
      pagesBlocked: 0,
    },
    candidates,
    drafts,
    warnings: [],
    errorCounts: {},
    timings: [],
    shortfallReasons: [],
    error: null,
  };
}

/** Saves a test run. Returns its id. */
export async function createTestRun(startedBy: string, startedById: string): Promise<string> {
  const run = buildTestRun(startedBy, startedById);
  await createRun(run, startedById);
  return run.runId;
}
