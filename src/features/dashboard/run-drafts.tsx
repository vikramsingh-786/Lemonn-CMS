"use client";

import { useEffect } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { can, type SessionUser } from "@/lib/roles";
import { ArticleReview } from "./article-review";
import { useResearchRun } from "./use-research-run";
import { useRunArticles } from "./use-run-articles";

/**
 * /articles/runs/[runId]: only the drafts one research run wrote, to review and open them (the
 * Drafts button of its card on /articles). The full run is on /research/[runId].
 */
export function RunDrafts({
  runId,
  user,
  title,
}: {
  runId: string;
  user: SessionUser;
  /** When the run ran and who started it, e.g. "14 Dec, 08:00 am IST · Scheduled". */
  title: string;
}) {
  const { run, status, error, notFound, running, canRetry, load, retry } = useResearchRun(user);

  useEffect(() => {
    void load(runId);
  }, [load, runId]);

  const drafts = run?.drafts ?? [];
  const { articles, opening, editError, editDraft } = useRunArticles(
    run ? runId : undefined,
    drafts.length,
  );

  return (
    <>
      <div className="flex flex-col gap-3">
        <Link
          href="/articles"
          className="inline-flex w-fit items-center gap-1.5 rounded text-sm text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <ArrowLeft aria-hidden className="size-4" />
          Articles
        </Link>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">
              Drafts
            </h1>
            <p className="mt-2 text-sm text-muted-foreground sm:text-base">{title}</p>
          </div>
          <Link
            href={`/research/${runId}?from=articles`}
            className="inline-flex items-center gap-1.5 rounded text-sm text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            Full research details
            <ArrowRight aria-hidden className="size-4" />
          </Link>
        </div>
      </div>

      {(error || editError) && (
        <p role="alert" className="text-sm text-destructive">
          {editError ?? error}
        </p>
      )}
      {notFound && (
        <p role="alert" className="text-sm text-destructive">
          Research run not found.
        </p>
      )}
      {!run && !notFound && status !== "error" && (
        <p className="text-sm text-muted-foreground">Loading drafts…</p>
      )}

      {run && (
        <ArticleReview
          drafts={drafts}
          hasRun={!running}
          cancelled={run.stage === "cancelled"}
          articles={articles}
          onEdit={(draft) => void editDraft(draft)}
          canEdit={can(user.role, "articles:edit")}
          canRun={canRetry}
          opening={opening}
          pending={run.draftQueue
            .filter((q) => !drafts.some((d) => d.candidateId === q.candidateId))
            // Backup stories: listed only while they may still be drafted.
            .filter((q) => q.draftError || drafts.length < (run?.draftTarget ?? 10))
            .map((q) => ({ headline: q.headline, reason: q.draftError ?? "Not drafted yet." }))}
          onRetryDrafts={() => void retry("draft")}
          busy={running}
        />
      )}
    </>
  );
}
