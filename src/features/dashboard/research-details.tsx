"use client";

import { useEffect } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { ArticleReview } from "./article-review";
import { DiscoveredStories } from "./discovered-stories";
import { OffTopicStories } from "./off-topic-stories";
import { ResearchFeed } from "./research-panel";
import { ResearchProgress } from "./research-progress";
import { can, type SessionUser } from "@/lib/roles";
import { CancelResearch } from "./cancel-research";
import { useResearchRun } from "./use-research-run";
import { useRunArticles } from "./use-run-articles";
import { VerificationReview } from "./verification-review";

/**
 * One run: the drafts it wrote (as on the dashboard, which shows only the latest run), pipeline
 * counts, source coverage, discovered and ranked stories, verification evidence and the live feed.
 * Drives the run while it is unfinished, like the home.
 */
export function ResearchDetails({
  runId,
  user,
  backTo = "dashboard",
}: {
  runId: string;
  user: SessionUser;
  /** Where the back link goes: /runs or /articles when opened from there, else the Dashboard. */
  backTo?: "dashboard" | "runs" | "articles";
}) {
  const {
    run,
    status,
    error,
    notice,
    notFound,
    running,
    canRetry,
    canCancel,
    load,
    retry,
    cancel,
  } = useResearchRun(user);

  useEffect(() => {
    void load(runId);
  }, [load, runId]);

  // Opened from "Drafts" on /articles (#articles): the section exists only once the run has loaded.
  const loaded = run !== null;
  useEffect(() => {
    if (loaded && window.location.hash === "#articles")
      document.getElementById("articles")?.scrollIntoView();
  }, [loaded]);

  const drafts = run?.drafts ?? [];
  // This run's drafts and their articles, and opening one in the editor.
  const { articles, opening, editError, editDraft } = useRunArticles(
    run ? runId : undefined,
    drafts.length,
  );

  return (
    <>
      <div className="flex flex-col gap-3">
        <Link
          href={backTo === "dashboard" ? `/?run=${runId}` : `/${backTo}`}
          className="inline-flex w-fit items-center gap-1.5 rounded text-sm text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <ArrowLeft aria-hidden className="size-4" />
          {backTo === "runs" ? "Runs" : backTo === "articles" ? "Articles" : "Dashboard"}
        </Link>
        <div>
          <Badge variant="neutral">Internal</Badge>
          <h1 className="mt-3 font-display text-3xl font-semibold tracking-tight sm:text-4xl">
            Research details
          </h1>
          <p className="mt-2 max-w-2xl text-sm text-muted-foreground sm:text-base">
            The drafts this run wrote, and how it found, ranked and verified its stories.
          </p>
          <p className="mt-2 font-mono text-xs text-muted-foreground">
            Run {runId}
            {run?.startedBy && <span className="font-sans"> · started by {run.startedBy}</span>}
          </p>
        </div>
        {canCancel && (
          <div>
            <CancelResearch onCancel={() => void cancel()} />
          </div>
        )}
      </div>

      {notice && running && (
        <p role="status" className="rounded-2xl bg-muted px-4 py-3 text-sm text-muted-foreground">
          {notice}
        </p>
      )}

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
        <p className="text-sm text-muted-foreground">Loading research run…</p>
      )}

      {run && (
        <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_340px] xl:items-start">
          <aside className="flex min-w-0 flex-col gap-5 xl:sticky xl:top-24 xl:order-last">
            <ResearchFeed run={run} />
          </aside>
          <div className="flex min-w-0 flex-col gap-5">
            <ResearchProgress run={run} />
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
            <DiscoveredStories
              run={run}
              busy={running}
              onVerify={
                canRetry && (run.stage === "completed" || run.stage === "failed")
                  ? (id) => void retry("verify-story", id)
                  : undefined
              }
            />
            <OffTopicStories run={run} />
            <VerificationReview
              run={run}
              onRetry={canRetry ? () => void retry("verify") : undefined}
              retrying={running}
              canExportGold={can(user.role, "runs:manage")}
            />
          </div>
        </div>
      )}
    </>
  );
}
