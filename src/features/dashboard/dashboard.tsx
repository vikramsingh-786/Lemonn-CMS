"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import type { ArticleCounts, UnreviewedDraft } from "@/features/articles/types";
import type { ConfiguredSource } from "@/features/research/types";
import { can, type SessionUser } from "@/lib/roles";
import { ArticleReview } from "./article-review";
import { DashboardSummary } from "./dashboard-summary";
import { NewsSources } from "./news-sources";
import { ResearchControls } from "./research-controls";
import { ResearchPanel } from "./research-panel";
import { UnreviewedDrafts } from "./unreviewed-drafts";
import { useResearchRun } from "./use-research-run";
import { useRunArticles } from "./use-run-articles";

/**
 * Home: start research, follow its progress, and review the final drafts. The internal details
 * (discovered and ranked stories, verification) live on /research/[runId]. Approved articles go
 * to WordPress from /articles; the cards at the top count them across every run.
 */
export function Dashboard({
  user,
  defaultSources,
  background = { worker: false, nextRun: null },
  counts = { editing: 0, toSend: 0, sentToday: 0 },
  unreviewed = [],
}: {
  user: SessionUser;
  /** Every source, on or off as an admin chose; the switches start from this. */
  defaultSources: ConfiguredSource[];
  /** The background worker (runs continue with the page closed) and the next scheduled run. */
  background?: { worker: boolean; nextRun: string | null };
  /** Articles in editing, to send and sent today, across every run (as of page load). */
  counts?: ArticleCounts;
  /** Unopened drafts of recent runs (the run shown here is left out below). */
  unreviewed?: UnreviewedDraft[];
}) {
  const canRun = can(user.role, "research:run");
  const canEdit = can(user.role, "articles:edit");
  const [sources, setSources] = useState<ConfiguredSource[]>(defaultSources);
  const {
    run,
    status,
    error,
    notice,
    running,
    canRetry,
    canCancel,
    load,
    loadCurrent,
    start,
    retry,
    cancel,
  } = useResearchRun(user);
  const runId = run?.runId;
  const draftCount = run?.drafts.length ?? 0;

  // Which drafts already have an article (and its status), and opening one in the editor.
  const { articles, opening, editError, editDraft } = useRunArticles(runId, draftCount);

  useEffect(() => {
    // Revisit / refresh: reload the run named in the URL; without one (new tab, refresh before
    // the URL was updated, another device), show the run in progress or the latest one.
    const runId = new URLSearchParams(window.location.search).get("run");
    const show = (id: string | null) => {
      if (id) window.history.replaceState(null, "", `?run=${id}`);
    };
    if (runId)
      void load(runId).then((found) => {
        if (found) return;
        window.history.replaceState(null, "", window.location.pathname);
        void loadCurrent().then(show);
      });
    else void loadCurrent().then(show);
  }, [load, loadCurrent]);

  const enabledSources = sources.filter((s) => s.enabled).length;
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const sourcesRef = useRef<HTMLElement>(null);

  /** Opens the source switches and scrolls to them. */
  function changeSources() {
    setSourcesOpen(true);
    requestAnimationFrame(() =>
      sourcesRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }),
    );
  }

  function runResearch() {
    if (running) return;
    void start(
      sources.map(({ id, enabled }) => ({ id, enabled })),
      // Keep the Run ID in the URL so a refresh or revisit shows this run again.
      (runId) => window.history.replaceState(null, "", `?run=${runId}`),
    );
  }

  const drafts = run?.drafts ?? [];

  return (
    <>
      {/* Hero: title on the left, primary action on the right. */}
      <div className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">
            News Research Dashboard
          </h1>
          <p className="mt-2 max-w-xl text-sm text-muted-foreground sm:text-base">
            Research market news, review the evidence-backed drafts, and send approved articles to
            WordPress.
          </p>
        </div>
        <ResearchControls
          status={status}
          enabledSources={enabledSources}
          onResearch={runResearch}
          onCancel={canCancel ? () => void cancel() : undefined}
          driving={running && canRetry}
          background={background}
          readOnly={!canRun}
          totalSources={sources.length}
          onChangeSources={changeSources}
          className="shrink-0"
        />
      </div>

      <DashboardSummary researchStatus={status} nextRun={background.nextRun} counts={counts} />

      {notice && running && (
        <p role="status" className="rounded-2xl bg-muted px-4 py-3 text-sm text-muted-foreground">
          {notice}
        </p>
      )}

      {((status !== "error" && error) || editError) && (
        <p role="alert" className="text-sm text-destructive">
          {editError ?? error}
        </p>
      )}

      {/* Main column + sticky right panel (stacks on smaller screens). */}
      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_340px] xl:items-start">
        <aside className="flex min-w-0 flex-col gap-5 xl:sticky xl:top-24 xl:order-last">
          <ResearchPanel
            status={status}
            run={run}
            error={error}
            enabledSources={enabledSources}
            onResearch={runResearch}
            canRun={canRun}
          />
          {run && (
            <Link
              href={`/research/${run.runId}`}
              className="surface-raised group flex items-center justify-between gap-3 rounded-lg border border-border bg-card px-5 py-4 text-sm transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <span>
                <span className="block font-medium">Internal research details</span>
                <span className="text-xs text-muted-foreground">
                  Discovered and ranked stories, verification evidence
                </span>
              </span>
              <ArrowRight
                aria-hidden
                className="size-4 shrink-0 transition-transform group-hover:translate-x-0.5"
              />
            </Link>
          )}
        </aside>

        <div className="flex min-w-0 flex-col gap-5">
          <UnreviewedDrafts
            drafts={unreviewed.filter((d) => d.runId !== runId)}
            canEdit={canEdit}
          />
          <ArticleReview
            drafts={drafts}
            hasRun={status === "done" || (run !== null && !running)}
            cancelled={status === "cancelled"}
            articles={articles}
            onEdit={(draft) => void editDraft(draft)}
            canEdit={canEdit}
            canRun={canRetry}
            opening={opening}
            pending={(run?.draftQueue ?? [])
              .filter((q) => !drafts.some((d) => d.candidateId === q.candidateId))
              // Backup stories: listed only while they may still be drafted.
              .filter((q) => q.draftError || drafts.length < (run?.draftTarget ?? 10))
              .map((q) => ({ headline: q.headline, reason: q.draftError ?? "Not drafted yet." }))}
            onRetryDrafts={() => void retry("draft")}
            busy={running}
          />
          <NewsSources
            ref={sourcesRef}
            open={sourcesOpen}
            onOpenChange={setSourcesOpen}
            sources={sources}
            onToggle={(id, enabled) =>
              setSources((prev) => prev.map((s) => (s.id === id ? { ...s, enabled } : s)))
            }
            disabled={running || !canRun}
            canManage={can(user.role, "sources:manage")}
          />
        </div>
      </div>
    </>
  );
}
