"use client";

import { RotateCw } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import type {
  CalculationCheck,
  CandidateReport,
  ClaimAssessment,
  EvidenceRecord,
  ResearchRun,
  SearchStep,
} from "@/features/research/types";
import { formatIst } from "./format";
import { CandidateStatusBadge, ClaimStatusBadge, SourceLink } from "./status";

const SOURCE_TYPE_LABEL: Record<EvidenceRecord["sourceType"], string> = {
  official_filing: "Exchange filing",
  official_company: "Company site",
  government_regulator: "Regulator / government",
  independent_news: "Independent news",
};

const BASIS_LABEL: Record<NonNullable<ClaimAssessment["basis"]>, string | null> = {
  fact: null,
  attributed: "Attributed",
  forecast: "Forecast",
  opinion: "Opinion",
};

const OUTCOME_CLASS: Record<SearchStep["outcome"], string> = {
  found: "text-success",
  nothing: "text-muted-foreground",
  failed: "text-warning",
  skipped: "text-muted-foreground",
};

const CHECK_LABEL: Record<CalculationCheck["check"], string> = {
  figure: "Figure",
  stage: "Deal stage",
  basis_period: "Basis / period",
  direction: "Direction",
  order_type: "Order",
};

/** Not-processed stories that a retry would pick up (failed, interrupted or stopped by a limit). */
const retryable = (c: CandidateReport) =>
  c.status === "verification_failed" ||
  (c.status === "not_processed" && !c.statusReason.startsWith("Not in the top"));

/**
 * Step 5 output: draft queue (best evidence first) and every checked story in rank order.
 * Fetched text is untrusted and rendered as plain text.
 */
export function VerificationReview({
  run,
  onRetry,
  retrying,
  canExportGold = false,
}: {
  run: ResearchRun;
  /** Admins: each story's details offer its gold-set case for download. */
  canExportGold?: boolean;
  /** Absent for read-only roles: no Retry button. */
  onRetry?: () => void;
  retrying: boolean;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const { candidates, draftQueue } = run;
  const checked = candidates.filter((c) => c.status !== "queued" && c.status !== "not_processed");
  const notProcessed = candidates.filter((c) => c.status === "not_processed").length;
  const toRetry = candidates.filter(retryable).length;
  if (checked.length === 0 && toRetry === 0) return null;
  const open = candidates.find((c) => c.id === openId) ?? null;
  const queuePosition = new Map(draftQueue.map((d, i) => [d.candidateId, i + 1]));

  return (
    <section
      id="verification"
      aria-labelledby="verification-heading"
      className="surface-raised scroll-mt-28 rounded-lg border border-border bg-card"
    >
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-border px-5 py-4 sm:px-6 sm:py-5">
        <div>
          <h2
            id="verification-heading"
            className="font-display text-lg font-semibold tracking-tight"
          >
            Verification
          </h2>
          <p className="mt-1.5 max-w-prose text-sm text-muted-foreground">
            Claims checked against the responsible organisation&apos;s official source. Statuses
            come from application rules, not the AI. &ldquo;Unverified&rdquo; never means false.
            {notProcessed > 0 && ` ${notProcessed} stories were not processed.`}
          </p>
        </div>
        {toRetry > 0 && onRetry && (
          <Button variant="outline" size="sm" onClick={onRetry} disabled={retrying}>
            <RotateCw aria-hidden />
            Retry {toRetry} failed / unfinished
          </Button>
        )}
      </div>

      <div className="border-b border-border px-5 py-4 sm:px-6">
        <h3 className="text-sm font-semibold">
          Draft queue{" "}
          <span className="font-normal text-muted-foreground tabular-nums">
            {draftQueue.length} / {run.draftTarget}
          </span>
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          Best-evidenced stories first: verified stories, then partially verified ones. One story
          per event; other reports of the same event are listed under it. Stories past the first{" "}
          {run.draftTarget} are backups, drafted only when one above can&apos;t be. Every draft
          needs human review.
        </p>
        {draftQueue.length === 0 ? (
          <p className="mt-3 rounded-2xl bg-muted px-4 py-3 text-xs text-muted-foreground">
            No story is verified strongly enough to draft yet.
          </p>
        ) : (
          <ol className="mt-3 flex flex-col gap-1.5 text-sm">
            {draftQueue.map((d, i) => (
              <li key={d.candidateId} className="flex flex-wrap items-center gap-2">
                <span className="w-5 font-mono text-xs text-muted-foreground">{i + 1}.</span>
                <Badge variant="success">Score {d.verificationScore}</Badge>
                {d.trend !== undefined && <Badge variant="outline">Trending {d.trend}</Badge>}
                <Badge variant={d.readiness === "ready_for_review" ? "neutral" : "warning"}>
                  {d.readiness === "ready_for_review" ? "Ready for review" : "Needs recheck"}
                </Badge>
                {i >= run.draftTarget && (
                  <Badge variant="neutral" title="Drafted only if a story above can't be">
                    Backup
                  </Badge>
                )}
                <button
                  type="button"
                  onClick={() => setOpenId(d.candidateId)}
                  className="min-w-0 flex-1 truncate rounded text-left font-medium hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  {d.headline}
                </button>
                {d.sameStory && d.sameStory.length > 0 && (
                  <span
                    className="w-full pl-7 text-xs text-muted-foreground"
                    title={d.sameStory.map((o) => `${o.publisher}: ${o.headline}`).join("\n")}
                  >
                    Same event also reported by {d.sameStory.map((o) => o.publisher).join(", ")}
                  </span>
                )}
              </li>
            ))}
          </ol>
        )}
      </div>

      <ul className="grid gap-3 p-4 sm:grid-cols-2 sm:p-5">
        {checked.map((c) => (
          <li
            key={c.id}
            className="flex min-w-0 flex-col gap-2.5 rounded-2xl border border-border bg-background/40 p-4 text-sm"
          >
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-mono text-muted-foreground">#{c.rank}</span>
              <CandidateStatusBadge candidate={c} />
              {c.verificationScore !== null && (
                <Badge variant="outline">Evidence score {c.verificationScore}</Badge>
              )}
              {queuePosition.has(c.id) && (
                <Badge variant="success">Draft #{queuePosition.get(c.id)}</Badge>
              )}
              {c.flags && c.flags.length > 0 && (
                <Badge variant="warning">
                  {c.flags.length} warning{c.flags.length === 1 ? "" : "s"}
                </Badge>
              )}
              <span className="pill-raised rounded-full bg-muted px-3 py-1 font-medium">
                {c.publisher}
              </span>
            </div>
            <p className="line-clamp-3 leading-snug font-medium">{c.headline}</p>
            <p className="text-xs text-muted-foreground">{c.statusReason}</p>
            {c.draftBlock && (
              <p className="text-xs text-muted-foreground">Not drafted: {c.draftBlock}</p>
            )}
            <div className="mt-auto flex items-center justify-between gap-2 border-t border-border pt-3 text-xs">
              <span className="text-muted-foreground tabular-nums">
                {c.claims.length} claim{c.claims.length === 1 ? "" : "s"} · {c.evidence.length}{" "}
                evidence
              </span>
              <Button variant="outline" size="sm" onClick={() => setOpenId(c.id)}>
                View details
              </Button>
            </div>
          </li>
        ))}
      </ul>

      <Dialog
        open={open !== null}
        onClose={() => setOpenId(null)}
        title={open ? open.headline : ""}
        className="max-h-[85vh] max-w-3xl overflow-y-auto"
      >
        {open && (
          <Details
            c={open}
            goldHref={
              canExportGold
                ? `/api/research/${run.runId}/gold?candidate=${encodeURIComponent(open.id)}`
                : null
            }
          />
        )}
      </Dialog>
    </section>
  );
}

function Details({ c, goldHref }: { c: CandidateReport; goldHref: string | null }) {
  const evidenceById = new Map(c.evidence.map((e) => [e.id, e]));
  return (
    <div className="space-y-5 text-xs text-foreground">
      <div className="flex flex-wrap items-center gap-2">
        <CandidateStatusBadge candidate={c} />
        <SourceLink href={c.url}>Found via {c.publisher}</SourceLink>
        {c.originalSource && (
          <span className="text-muted-foreground">· credits {c.originalSource}</span>
        )}
        {goldHref && c.evidence.length > 0 && (
          <a
            href={goldHref}
            download
            className="ml-auto text-muted-foreground underline-offset-2 hover:underline"
            title="Download this story as a gold-set test case (correct its expected result first)"
          >
            Export as test case
          </a>
        )}
      </div>
      <p className="text-muted-foreground">{c.statusReason}</p>
      {c.draftBlock && <p className="text-muted-foreground">Not drafted: {c.draftBlock}</p>}
      {c.trend && <p className="text-muted-foreground">Trending: {trendText(c.trend)}</p>}
      {c.flags && c.flags.length > 0 && (
        <div className="rounded-2xl border border-warning/40 px-4 py-3">
          <h3 className="text-sm font-semibold">Warnings for editors</h3>
          <ul className="mt-1.5 list-disc space-y-0.5 pl-4">
            {c.flags.map((f) => (
              <li key={f.kind + f.note}>{f.note}</li>
            ))}
          </ul>
        </div>
      )}
      {c.verificationScore !== null && (
        <div>
          <h3 className="text-sm font-semibold">Evidence score {c.verificationScore}</h3>
          <p className="mt-1 text-muted-foreground">
            {c.verificationScoreReasons.join(" · ") || "No supporting evidence."} ·{" "}
            {c.independentSources} independent publisher(s) after merging copies
          </p>
        </div>
      )}

      {c.claims.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold">Claims</h3>
          <ul className="mt-2 space-y-2">
            {c.claims.map((claim) => (
              <li key={claim.id} className="rounded-2xl bg-muted px-4 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  {claim.materiality === "low" ? (
                    <Badge variant="outline">Not checked</Badge>
                  ) : (
                    <ClaimStatusBadge status={claim.status} />
                  )}
                  {claim.supporting && <Badge variant="outline">Supporting detail</Badge>}
                  {claim.basis && BASIS_LABEL[claim.basis] && (
                    <Badge variant="neutral">{BASIS_LABEL[claim.basis]}</Badge>
                  )}
                  <span className="text-muted-foreground">
                    {claim.materiality} materiality · {claim.type.replace(/_/g, " ")}
                    {claim.stage !== "not_applicable" && ` · stage: ${claim.stage}`} · authority:{" "}
                    {claim.authority}
                    {claim.eventDate && ` · when: ${claim.eventDate}`}
                  </span>
                </div>
                <p className="mt-1 font-medium">{claim.claim}</p>
                {claim.figures.length > 0 && (
                  <p className="mt-0.5 text-muted-foreground">
                    Figures: {claim.figures.join(" · ")}
                  </p>
                )}
                {claim.explanation && <p className="mt-1">{claim.explanation}</p>}
                {claim.gaps && <p className="mt-0.5 text-warning">Not confirmed: {claim.gaps}</p>}
                {claim.links.filter((l) => l.relation !== "does_not_establish").length > 0 && (
                  <ul className="mt-1.5 flex flex-col gap-0.5">
                    {claim.links
                      .filter((l) => l.relation !== "does_not_establish")
                      .map((l) => {
                        const e = evidenceById.get(l.evidenceId);
                        return e ? (
                          <li key={l.evidenceId} className="flex min-w-0 items-baseline gap-2">
                            <span
                              className={
                                l.relation === "supports"
                                  ? "shrink-0 text-success"
                                  : "shrink-0 text-warning"
                              }
                            >
                              {l.relation === "supports" ? "Supports" : "Contradicts"}
                            </span>
                            <SourceLink href={e.url}>{e.title || e.url}</SourceLink>
                          </li>
                        ) : null;
                      })}
                  </ul>
                )}
                {claim.calculations && (
                  <Calculations
                    checks={claim.calculations}
                    title={
                      c.evidence.find((e) => e.url === claim.calculations!.evidenceUrl)?.title ||
                      claim.calculations.evidenceUrl
                    }
                  />
                )}
                {claim.searchPlan && claim.searchPlan.length > 0 && (
                  <Plan steps={claim.searchPlan} />
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {c.officialSources.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold">Official source checks</h3>
          <ul className="mt-2 space-y-1">
            {c.officialSources.map((s) => (
              <li key={s.entity} className="flex flex-wrap items-baseline gap-2">
                <Badge variant={s.status === "validated" ? "success" : "neutral"}>{s.status}</Badge>
                <span className="font-medium">{s.entity}</span>
                {s.domain && <span className="font-mono">{s.domain}</span>}
                <span className="text-muted-foreground">{s.reason}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {c.retrievalFailures && c.retrievalFailures.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold">Pages that could not be read</h3>
          <ul className="mt-2 space-y-0.5 break-all text-muted-foreground">
            {c.retrievalFailures.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </div>
      )}

      {c.evidence.length > 0 && (
        <div>
          <h3 className="text-sm font-semibold">Evidence</h3>
          <ul className="mt-2 space-y-2">
            {c.evidence.map((e) => (
              <li key={e.id} className="rounded-2xl border border-border px-4 py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={e.kind === "primary" ? "success" : "outline"}>
                    {e.kind === "primary" ? "Official" : "Secondary"}
                  </Badge>
                  <span>{SOURCE_TYPE_LABEL[e.sourceType]}</span>
                  {e.stale && <Badge variant="warning">Older than the story</Badge>}
                  <span className="text-muted-foreground">
                    {e.retrieval === "page" ? "page read" : "snippet only"} · {e.publisher} · source
                    date {e.publishedAt ? formatIst(e.publishedAt) : "unknown"} · retrieved{" "}
                    {formatIst(e.retrievedAt)}
                  </span>
                </div>
                <p className="mt-1 flex min-w-0">
                  <SourceLink href={e.url}>{e.title || e.url}</SourceLink>
                </p>
                {e.excerpt && <p className="mt-1 text-muted-foreground">{e.excerpt}</p>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** The deterministic checks behind a claim's status, against one official passage. */
function Calculations({
  checks,
  title,
}: {
  checks: NonNullable<ClaimAssessment["calculations"]>;
  title: string;
}) {
  const failed = checks.results.filter((r) => !r.passed).length;
  return (
    <details className="mt-2">
      <summary className="cursor-pointer text-muted-foreground">
        Checks against the official source ({checks.results.length - failed} passed
        {failed > 0 && `, ${failed} failed`})
      </summary>
      <p className="mt-1 flex min-w-0">
        <SourceLink href={checks.evidenceUrl}>{title}</SourceLink>
      </p>
      <ul className="mt-1 space-y-0.5">
        {checks.results.map((r, i) => (
          <li key={i} className="flex items-baseline gap-2">
            <span className={r.passed ? "shrink-0 text-success" : "shrink-0 text-warning"}>
              {r.passed ? "✓" : "✗"}
            </span>
            <span>
              {CHECK_LABEL[r.check]}: <span className="font-medium">{r.subject}</span>
              {r.note && <span className="text-muted-foreground"> · {r.note}</span>}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** Where verification looked for a claim's official evidence. */
function Plan({ steps }: { steps: readonly SearchStep[] }) {
  return (
    <details className="mt-2">
      <summary className="cursor-pointer text-muted-foreground">
        Where we looked ({steps.length})
      </summary>
      <ol className="mt-1 space-y-0.5">
        {steps.map((st, i) => (
          <li key={i} className="flex items-baseline gap-2">
            <span className={`w-14 shrink-0 ${OUTCOME_CLASS[st.outcome]}`}>{st.outcome}</span>
            <span>
              <span className="font-medium">{st.source}</span>
              <span className="text-muted-foreground"> · {st.detail}</span>
            </span>
          </li>
        ))}
      </ol>
    </details>
  );
}

/** "12 publishers on Google News · in Google Trends", or the fallback score. */
function trendText(trend: NonNullable<CandidateReport["trend"]>): string {
  const parts = [
    trend.googlePublishers === null
      ? null
      : `${trend.googlePublishers} ${trend.googlePublishers === 1 ? "publisher" : "publishers"} on Google News in the last day`,
    trend.googleTrends ? "in India's Google Trends" : null,
  ].filter(Boolean);
  return parts.length > 0
    ? parts.join(" · ")
    : `score ${trend.score} (Google News unavailable: sites that ran it)`;
}
