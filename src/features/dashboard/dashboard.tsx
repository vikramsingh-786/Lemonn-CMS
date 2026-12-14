"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, CircleCheck } from "lucide-react";
import type { ArticleCounts, ArticleSummary, UnreviewedDraft } from "@/features/articles/types";
import type { ConfiguredSource } from "@/features/research/types";
import { can, type SessionUser } from "@/lib/roles";
import { ArticleQueue } from "./article-queue";
import { DashboardSummary } from "./dashboard-summary";
import { NewsSources } from "./news-sources";
import { ResearchControls } from "./research-controls";
import { QuickLinks } from "./quick-links";
import { ResearchPanel } from "./research-panel";
import { UnreviewedDrafts } from "./unreviewed-drafts";
import { useResearchRun } from "./use-research-run";

/**
 * Home: what needs the editor now (drafts nobody opened, articles in editing, approved ones
 * waiting for WordPress, each with one action) and starting research. A run's own pages are
 * /runs/[runId], its drafts /articles/runs/[runId]; the cards at the top count across every run.
 */
export function Dashboard({
  user,
  defaultSources,
  background = { worker: false, nextRun: null },
  counts = { editing: 0, toSend: 0, sentToday: 0 },
  unreviewed = [],
  queue = { editing: [], toSend: [] },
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
  /** Articles in editing and approved ones to send, oldest first (as of page load). */
  queue?: { editing: ArticleSummary[]; toSend: ArticleSummary[] };
}) {
  const router = useRouter();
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
    cancel,
  } = useResearchRun(user);

  // A run that finishes while this page is open: its drafts join the queue.
  const wasRunning = useRef(false);
  useEffect(() => {
    if (wasRunning.current && !running) router.refresh();
    wasRunning.current = running;
  }, [running, router]);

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

  const nothingToDo =
    unreviewed.length === 0 && queue.editing.length === 0 && queue.toSend.length === 0;

  return (
    <>
      {/* Hero: title on the left, primary action on the right. */}
      <div className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">
            News Research Dashboard
          </h1>
          <p className="mt-2 max-w-xl text-sm text-muted-foreground sm:text-base">
            What needs you now, and new research. Each item has one action.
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

      {status !== "error" && error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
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
            <section
              aria-label="Latest run"
              className="surface-raised flex flex-col divide-y divide-border rounded-lg border border-border bg-card text-sm"
            >
              {[
                {
                  href: `/articles/runs/${run.runId}`,
                  label: `This run's drafts (${run.drafts.length})`,
                  text: "Review and open them",
                },
                {
                  href: `/runs/${run.runId}`,
                  label: "This run's details",
                  text: "Stories, verification evidence, off-topic",
                },
              ].map((l) => (
                <Link
                  key={l.href}
                  href={l.href}
                  className="group flex items-center justify-between gap-3 px-5 py-4 transition-colors first:rounded-t-lg last:rounded-b-lg hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <span>
                    <span className="block font-medium">{l.label}</span>
                    <span className="text-xs text-muted-foreground">{l.text}</span>
                  </span>
                  <ArrowRight
                    aria-hidden
                    className="size-4 shrink-0 transition-transform group-hover:translate-x-0.5"
                  />
                </Link>
              ))}
            </section>
          )}
        </aside>

        <div className="flex min-w-0 flex-col gap-5">
          <h2 className="font-display text-xl font-semibold tracking-tight">Needs you now</h2>
          {nothingToDo && (
            <p className="surface-raised flex items-center gap-2 rounded-lg border border-border bg-card px-5 py-4 text-sm text-muted-foreground">
              <CircleCheck aria-hidden className="size-4 text-success" />
              Nothing waiting: every draft is opened and every approved article is in WordPress.
            </p>
          )}
          <UnreviewedDrafts drafts={unreviewed} canEdit={canEdit} />
          <ArticleQueue
            id="queue-editing"
            title="In editing"
            note="Opened, not approved yet. Finish and approve them."
            articles={queue.editing}
            action="Continue"
            viewAll="/articles?view=draft"
          />
          <ArticleQueue
            id="queue-to-send"
            title="Ready to send"
            note="Approved, not in WordPress yet. Send the fresh ones first; check older ones are still news."
            articles={queue.toSend}
            action="Open"
            viewAll="/articles?view=to_send"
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
      <QuickLinks user={user} />
    </>
  );
}
