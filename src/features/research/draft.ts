import "server-only";
import type { ServerEnv } from "@/lib/env";
import { pool } from "@/lib/pool";
import { FetchError } from "@/lib/safe-fetch";
import { claimFacts, runDraftChecks } from "./draft-checks";
import { checkDuplicates, dedupPool, refreshQueue, releaseCovered } from "./draft-dedup";
import { measureTrending } from "./trending";
import { bodyHoles, normalizeBody } from "./body-format";
import { PARTIAL_REASON } from "./draft-score";
import { relevantExcerpt } from "./extract";
import { mainClaim } from "./event";
import { draftArticle, type DraftInput, type GeminiAccess } from "./gemini";
import { passIdFor } from "./operations";
import { loadEvidence, saveRun, stepInterrupted, type EvidencePassage } from "./run-store";
import {
  DRAFT_MIN,
  DRAFT_TARGET,
  type CandidateReport,
  type ClaimAssessment,
  type DraftQueueItem,
  type EvidenceRecord,
  type ResearchDraft,
  type ResearchRun,
} from "./types";

const CONCURRENCY = 2;
/** Per drafting pass, retries included. */
// 5 drafts and 3 backups, each possibly drafted twice (a missing section or FAQ answer: draftOne),
// plus the duplicate check and a retry after a crash. 16 until Dec 2026, before the second draft.
const MAX_GEMINI_CALLS = 24;
// Counted from the first drafting step; steps of CONCURRENCY drafts run back to back. A draft takes
// about 2 minutes (4 Dec 2026: 5 drafts in 290 s), so 10 need about 10 minutes.
const TIME_LIMIT_MS = 20 * 60_000;
const PASSAGES_PER_CLAIM = 2;
const PASSAGE_CHARS = 1200;
/**
 * The official document behind the main news, sent at this length: enough for its terms, dates,
 * earlier and next steps. Two 1,200-character passages a claim made thin articles (11 Dec 2026).
 */
const OFFICIAL_DOC_CHARS = 6000;

const NO_EVIDENCE_TEXT = "Evidence text unavailable — re-run verification";

function warnOnce(run: ResearchRun, message: string) {
  if (!run.warnings.includes(message)) run.warnings.push(message);
}

/**
 * One drafting step (Step 6): an original article for each of the next CONCURRENCY draft-queue
 * stories without a draft or a failure, from their claims and evidence, then deterministic checks.
 * Returns true when every queued story has been tried (a retry clears failures to try again).
 */
export async function draftStep(run: ResearchRun, env: ServerEnv): Promise<boolean> {
  // Up to DRAFT_TARGET drafts: a story whose draft failed is replaced by the next queued one (the
  // queue holds DRAFT_BACKUPS more), so one failure no longer means one draft fewer.
  const pending = () =>
    run.draftQueue
      .filter((q) => !q.draftError && !run.drafts.some((d) => d.candidateId === q.candidateId))
      .slice(0, Math.max(0, DRAFT_TARGET - run.drafts.length));
  let todo = pending();
  if (!env.GEMINI_API_KEY) {
    if (todo.length > 0) warnOnce(run, "Drafting skipped: GEMINI_API_KEY not set.");
    return finishDrafting(run);
  }
  if (todo.length === 0) return finishDrafting(run);

  run.stage = "drafting";
  run.currentStep = "draft";
  if (!run.draftPass) delete run.passIds?.draft; // a new pass: journaled and budgeted afresh
  const pass = (run.draftPass ??= {
    startedAt: new Date().toISOString(),
    aiCallsAtStart: run.counts.aiCallsUsed,
    stopReason: null,
  });
  if (!pass.stopReason && Date.now() > Date.parse(pass.startedAt) + TIME_LIMIT_MS)
    pass.stopReason = `Drafting time limit (${TIME_LIMIT_MS / 60_000} min) reached`;
  if (pass.stopReason) {
    for (const q of todo) q.draftError = `Not drafted: ${pass.stopReason}.`;
    return finishDrafting(run);
  }
  const access: GeminiAccess = {
    apiKey: env.GEMINI_API_KEY,
    model: env.GEMINI_MODEL_REASONING,
    spendCall: () => void run.counts.aiCallsUsed++,
    // Each draft call is reserved against the pass's budget before it is sent, and a draft Gemini
    // already returned (recorded in the journal) is reused if this step is repeated after a crash.
    ledger: {
      runId: run.runId,
      stage: "draft",
      passId: await passIdFor(run, "draft"),
      limits: { gemini: MAX_GEMINI_CALLS },
    },
  };
  // The most-read news first within each tier: how much each story that could be drafted is
  // trending on Google, measured once, then the queue is ordered by it.
  if ((await measureTrending(run, dedupPool(run))) > 0) refreshQueue(run);
  // One event, one article: an AI check over the queue and recent articles before any is written.
  await checkDuplicates(run, access);
  todo = pending();
  if (todo.length === 0) return finishDrafting(run);
  const passages = await loadEvidence(run.runId);
  const batch = todo.slice(0, CONCURRENCY);
  const failedIds: string[] = [];
  run.stageDetail = `Drafting ${run.drafts.length + 1}–${run.drafts.length + batch.length} of ${Math.min(run.draftQueue.length, DRAFT_TARGET)}`;

  await pool(batch, CONCURRENCY, async (q) => {
    const c = run.candidates.find((x) => x.id === q.candidateId);
    if (!c) {
      q.draftError = "Not drafted: story not found.";
      return;
    }
    // Cancelled, or this step's lock taken over: spend no more API calls on this step.
    const interrupted = await stepInterrupted(run.runId);
    if (interrupted) {
      q.draftError = `Not drafted: ${interrupted}`;
      return;
    }
    try {
      const draft = await draftOne(q, c, passages, access);
      if (typeof draft === "string") {
        q.draftError = draft;
        failedIds.push(c.id);
      } else {
        run.drafts = [...run.drafts.filter((d) => d.candidateId !== c.id), draft];
        c.draftId = draft.id;
        delete q.draftError;
        run.counts.drafts = run.drafts.length;
        // Saved at once, not at the end of the step (fenced: only while this step holds the run).
        // A failed save also fails the step's final save, which reports it.
        await saveRun(run).catch((e: unknown) => console.error("saveRun failed", run.runId, e));
      }
    } catch (e) {
      // A budget, or Gemini wanting paying first (402): the other drafts would fail the same way.
      if (e instanceof FetchError && (e.kind === "budget" || e.kind === "payment")) {
        if (e.kind === "payment")
          run.errorCounts["gemini:payment"] = (run.errorCounts["gemini:payment"] ?? 0) + 1;
        pass.stopReason = e.message;
        q.draftError = `Not drafted: ${e.message}.`;
      } else {
        const key = `gemini:${e instanceof FetchError ? e.kind : "unavailable"}`;
        run.errorCounts[key] = (run.errorCounts[key] ?? 0) + 1;
        q.draftError = `Draft generation failed: ${e instanceof FetchError ? e.message : "unexpected error"}.`;
        failedIds.push(c.id);
      }
    }
    run.counts.drafts = run.drafts.length;
  });
  // Another report of a failed story's event, set aside for it, can still be drafted. After the
  // batch: the queue is rebuilt, which would lose a failure recorded by a draft still running.
  for (const id of failedIds) releaseCovered(run, id);
  return false;
}

/** Ends the drafting pass: drafts in queue order, counts and why fewer drafts exist. */
function finishDrafting(run: ResearchRun): true {
  const order = new Map(run.draftQueue.map((q, i) => [q.candidateId, i]));
  run.drafts.sort((a, b) => (order.get(a.candidateId) ?? 99) - (order.get(b.candidateId) ?? 99));
  run.counts.drafts = run.drafts.length;
  updateShortfall(run);
  if (run.draftPass)
    run.timings.push({ stage: "draft", ms: Date.now() - Date.parse(run.draftPass.startedAt) });
  delete run.draftPass;
  return true;
}

/** Why fewer than DRAFT_TARGET drafts exist. */
function updateShortfall(run: ResearchRun) {
  const reasons: string[] = [];
  if (run.drafts.length >= DRAFT_TARGET) {
    run.shortfallReasons = [];
    return;
  }
  if (run.draftQueue.length < DRAFT_TARGET) {
    const partial = run.draftQueue.filter((q) => q.reason === PARTIAL_REASON).length;
    const met = run.draftQueue.length - partial;
    reasons.push(
      `Only ${met} ${met === 1 ? "story" : "stories"} met the evidence bar for drafting (verified, or every high-materiality claim verified).`,
    );
    if (partial > 0)
      reasons.push(
        `${partial} partially verified ${partial === 1 ? "story was" : "stories were"} also drafted for the author to review before publishing.`,
      );
    if (run.draftQueue.length < DRAFT_MIN)
      reasons.push(
        `Fewer than ${DRAFT_MIN} checked stories were verified or partially verified; unverified and conflicting stories are never drafted.`,
      );
  }
  const merged = run.draftQueue.reduce((n, q) => n + (q.sameStory?.length ?? 0), 0);
  if (merged > 0)
    reasons.push(
      `${merged} checked ${merged === 1 ? "story was" : "stories were"} about the same event as a queued story and ${merged === 1 ? "was" : "were"} not drafted again.`,
    );
  const failed = run.draftQueue.filter((q) => q.draftError);
  if (failed.length > 0) {
    reasons.push(
      `${failed.length} queued ${failed.length === 1 ? "story was" : "stories were"} not drafted: ${[...new Set(failed.map((q) => q.draftError))].join(" ")}`,
    );
  }
  if (
    run.draftQueue.length > 0 &&
    !run.drafts.length &&
    !failed.length &&
    run.warnings.some((w) => w.startsWith("Drafting skipped"))
  ) {
    reasons.push("Drafting skipped: GEMINI_API_KEY not set.");
  }
  run.shortfallReasons = reasons;
}

/** Drafts one story; returns a skip reason string instead of a draft when it can't be drafted. */
async function draftOne(
  q: DraftQueueItem,
  c: CandidateReport,
  passages: Record<string, EvidencePassage>,
  access: GeminiAccess,
): Promise<ResearchDraft | string> {
  const verified = c.claims.filter((a) => a.status === "verified");
  const partial = c.claims.filter(
    (a) => a.materiality !== "low" && a.status === "partially_verified",
  );
  if (verified.length === 0 && partial.length === 0)
    return "Not drafted: the story has no verified or partially verified claims.";
  const evidence = new Map(c.evidence.map((e) => [e.id, e]));
  const supportOf = (a: ClaimAssessment) =>
    a.links
      .filter((l) => l.relation === "supports")
      .map((l) => evidence.get(l.evidenceId))
      .filter((e) => e !== undefined);
  // Saved passage around the claim, else the record's own excerpt or title (snippets, news).
  const passageFor = (a: ClaimAssessment, e: EvidenceRecord) =>
    passages[e.id]
      ? relevantExcerpt(
          passages[e.id]!.text,
          [{ text: a.claim, figures: a.figures }],
          PASSAGE_CHARS,
        )
      : e.excerpt || e.title;
  const describe = (a: ClaimAssessment, kId: string, texts: readonly EvidenceRecord[]) => {
    const supporting = supportOf(a);
    return {
      kId,
      assessment: a,
      official: supporting.filter((e) => e.kind === "primary" && e.retrieval === "page"),
      secondary: supporting.filter((e) => e.kind === "secondary"),
      texts: texts
        .slice(0, PASSAGES_PER_CLAIM)
        .map((e) => ({ organisation: e.organisation, url: e.url, passage: passageFor(a, e) }))
        .filter((t) => t.passage),
    };
  };
  const claims = verified.map((a, i) =>
    describe(
      a,
      `K${i + 1}`,
      supportOf(a).filter((e) => e.kind === "primary" && e.retrieval === "page" && passages[e.id]),
    ),
  );
  const partialClaims = partial.map((a, i) => describe(a, `P${i + 1}`, supportOf(a)));
  const all = [...claims, ...partialClaims];
  if (all.every((k) => k.texts.length === 0)) return `Not drafted: ${NO_EVIDENCE_TEXT}.`;

  const unconfirmed = [
    ...c.claims
      .filter(
        (a) =>
          a.materiality !== "low" && a.status !== "verified" && a.status !== "partially_verified",
      )
      .map((a) => a.claim),
    ...verified.map((a) => a.gaps.trim()).filter(Boolean),
  ];
  const warnings = (c.flags ?? []).map((f) => f.note);
  const input: DraftInput = {
    verifiedClaims: claims.map((k) => ({
      id: k.kId,
      claim: k.assessment.claim,
      authority: k.assessment.authority,
      figures: k.assessment.figures,
      basis: k.assessment.basis ?? "fact",
      eventDate: k.assessment.eventDate ?? "",
      evidence: k.texts,
    })),
    partiallyVerifiedClaims: partialClaims.map((k) => ({
      id: k.kId,
      claim: k.assessment.claim,
      authority: k.assessment.authority,
      figures: k.assessment.figures,
      whyPartial: k.assessment.explanation,
      unconfirmedFigures: k.assessment.unconfirmedFigures ?? [],
      basis: k.assessment.basis ?? "fact",
      eventDate: k.assessment.eventDate ?? "",
      evidence: k.texts,
    })),
    unconfirmed,
    warnings,
    originalReport: { publisher: c.publisher, url: c.url, publishedAt: c.publishedAt },
  };
  const main = mainClaim(c);
  const mainId = all.find((k) => k.assessment.id === main?.id)?.kId;
  if (mainId) input.mainClaimId = mainId;
  // The official page behind the main news (else behind any verified claim), at length.
  const ordered = [...all].sort((a, b) => (a.kId === mainId ? -1 : b.kId === mainId ? 1 : 0));
  const officialRecord = ordered.flatMap((k) => k.official).find((e) => passages[e.id] && !e.stale);
  if (officialRecord) {
    const text = relevantExcerpt(
      passages[officialRecord.id]!.text,
      all.map((k) => ({ text: k.assessment.claim, figures: k.assessment.figures })),
      OFFICIAL_DOC_CHARS,
    );
    if (text.trim())
      input.officialDocument = {
        organisation: officialRecord.organisation,
        url: officialRecord.url,
        text,
      };
  }

  // The one body format lemonn-website renders, whatever layout the model chose.
  const first = await draftArticle(input, access);
  let out = { ...first, body: normalizeBody(first.body) };
  // A section without text or an FAQ without its answer would show on the website: draft once
  // more, saying what was missing, and keep whichever draft has fewer holes.
  const holes = bodyHoles(out.body);
  if (holes.length > 0) {
    try {
      const again = await draftArticle({ ...input, formatProblems: holes }, access);
      const second = { ...again, body: normalizeBody(again.body) };
      if (bodyHoles(second.body).length < holes.length) out = second;
    } catch (e) {
      // Out of AI budget or the call failed: the first draft stays, its holes flagged by the checks.
      if (!(e instanceof FetchError)) throw e;
    }
  }
  const passagesText = [
    ...all.flatMap((k) => k.texts.map((t) => t.passage)),
    ...(input.officialDocument ? [input.officialDocument.text] : []),
  ];
  const partialFigures = partialClaims.flatMap((k) => k.assessment.figures);
  const checks = runDraftChecks(out, {
    // Claim text minus figures the official source did not confirm (a reporter's wrong percentage).
    allowedText: [...all.map((k) => claimFacts(k.assessment)), ...passagesText].join("\n"),
    givenIds: all.map((k) => k.kId),
    copySources: [...passagesText, c.headline, ...c.otherReports.map((r) => r.title)],
    // Only when there's a partly verified figure to attribute: no clutter on an all-verified story.
    ...(partialFigures.length > 0 && {
      attribution: {
        figures: partialFigures,
        confirmedText: [
          ...claims.map((k) => claimFacts(k.assessment)),
          ...claims.flatMap((k) => k.texts.map((t) => t.passage)),
        ].join("\n"),
      },
    }),
  });
  const used = all.filter((k) => out.claimIdsUsed.includes(k.kId));
  const usedPartial = used.filter((k) => k.kId.startsWith("P"));
  const failed = checks.filter((x) => !x.passed);
  // Verification's warnings (old news, an order that is only an LoI…) always need an editor's look.
  const ready =
    q.readiness === "ready_for_review" &&
    failed.length === 0 &&
    usedPartial.length === 0 &&
    warnings.length === 0;
  const uniq = (xs: string[]) => [...new Set(xs)];

  return {
    id: `d-${c.id}`,
    candidateId: c.id,
    headline: out.headline,
    summary: out.summary,
    body: out.body,
    seoTitle: out.seoTitle,
    seoDescription: out.seoDescription,
    originalUrl: c.url,
    publisher: c.publisher,
    sourcePublishedAt: c.publishedAt,
    // Only URLs from our own evidence records, never model output.
    officialEvidenceUrls: uniq(used.flatMap((k) => k.official.map((e) => e.url))),
    secondaryEvidenceUrls: uniq(used.flatMap((k) => k.secondary.map((e) => e.url))),
    verificationStatus: c.status === "verified" ? "verified" : "partially_verified",
    category: out.category,
    tags: out.tags,
    claimEvidence: used.map((k) => ({
      claim: k.kId.startsWith("P")
        ? `${k.assessment.claim} (partially verified)`
        : k.assessment.claim,
      evidenceUrls: uniq(
        k.kId.startsWith("P")
          ? [...k.official, ...k.secondary].map((e) => e.url)
          : k.official.map((e) => e.url),
      ),
    })),
    missingEvidenceWarnings: [
      ...warnings.map((w) => `Verification warning: ${w}`),
      ...partialClaims.map(
        (k) =>
          `Partially verified, check before publishing: ${k.assessment.claim} (${k.assessment.explanation})`,
      ),
      ...unconfirmed,
    ],
    checks,
    readiness: ready ? "ready_for_review" : "needs_recheck",
    readinessReason: ready
      ? "Every check passed and every material claim is verified. Still needs human review before publishing."
      : [
          usedPartial.length > 0 &&
            "Uses partially verified claims (attributed, not official fact); the author must check them before publishing.",
          q.readiness !== "ready_for_review" &&
            usedPartial.length === 0 &&
            "Some supporting claims are not verified.",
          warnings.length > 0 &&
            `Verification raised ${warnings.length} warning${warnings.length === 1 ? "" : "s"} (listed below); check the draft follows them.`,
          ...failed.map((x) => `${x.check.replace("_", " ")}: ${x.note}`),
        ]
          .filter(Boolean)
          .join(" "),
    model: access.model,
    createdAt: new Date().toISOString(),
    researchedAt: new Date().toISOString(),
  };
}
