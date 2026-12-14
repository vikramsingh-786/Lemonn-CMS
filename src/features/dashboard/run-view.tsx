"use client";

import { useEffect } from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { can, type SessionUser } from "@/lib/roles";
import { CancelResearch } from "./cancel-research";
import { DiscoveredStories } from "./discovered-stories";
import { OffTopicStories } from "./off-topic-stories";
import { ResearchFeed } from "./research-panel";
import { ResearchProgress } from "./research-progress";
import { useResearchRun } from "./use-research-run";
import { VerificationReview } from "./verification-review";

export type RunTab = "overview" | "stories" | "verification" | "off-topic";

/**
 * One of a run's pages (/runs/[runId]/…). Each loads the run and, while it is unfinished, drives
 * it like the Dashboard does.
 */
export function RunView({ runId, user, tab }: { runId: string; user: SessionUser; tab: RunTab }) {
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

  return (
    <>
      {notice && running && (
        <p role="status" className="rounded-2xl bg-muted px-4 py-3 text-sm text-muted-foreground">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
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

      {run && tab === "overview" && (
        <div className="flex flex-col gap-5">
          <div className="flex flex-wrap items-center gap-3">
            <Link
              href={`/articles/runs/${runId}`}
              className="inline-flex items-center gap-1.5 rounded text-sm font-medium underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              {run.drafts.length} draft{run.drafts.length === 1 ? "" : "s"}
              <ArrowRight aria-hidden className="size-4" />
            </Link>
            {canCancel && <CancelResearch onCancel={() => void cancel()} />}
          </div>
          <ResearchProgress run={run} />
          {/* What the run is looking at right now: only while it runs. */}
          {running && <ResearchFeed run={run} />}
        </div>
      )}
      {run && tab === "stories" && (
        <DiscoveredStories
          run={run}
          busy={running}
          onVerify={
            canRetry && (run.stage === "completed" || run.stage === "failed")
              ? (id) => void retry("verify-story", id)
              : undefined
          }
        />
      )}
      {run && tab === "verification" && (
        <VerificationReview
          run={run}
          onRetry={canRetry ? () => void retry("verify") : undefined}
          retrying={running}
          canExportGold={can(user.role, "runs:manage")}
        />
      )}
      {run && tab === "off-topic" && <OffTopicView run={run} />}
    </>
  );
}

/** Off-topic stories, or why there are none (the list hides itself when empty). */
function OffTopicView({ run }: { run: NonNullable<ReturnType<typeof useResearchRun>["run"]> }) {
  const total = run.coverage.reduce((n, c) => n + c.offTopic, 0);
  if (total === 0)
    return <p className="text-sm text-muted-foreground">This run kept every story it found.</p>;
  return <OffTopicStories run={run} />;
}
