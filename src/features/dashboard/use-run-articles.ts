"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { ArticleSummary } from "@/features/articles/types";
import type { ResearchDraft } from "@/features/research/types";

/**
 * A run's drafts and their articles, for the draft cards (dashboard and run page): which drafts
 * already have an article (and its status), and opening a draft in the editor, creating its
 * article the first time.
 */
export function useRunArticles(runId: string | undefined, draftCount: number) {
  const [articles, setArticles] = useState<Record<string, ArticleSummary>>({});
  /** The draft whose article is being created, then the one whose editor is loading. */
  const [creating, setCreating] = useState<string | null>(null);
  const [target, setTarget] = useState<string | null>(null);
  // Pending only until the editor has loaded; coming back to this page (its state is kept) never
  // shows a stale "Opening…".
  const [navigating, startNavigation] = useTransition();
  const [editError, setEditError] = useState<string | null>(null);
  const router = useRouter();

  useEffect(() => {
    if (!runId || draftCount === 0) return;
    let live = true;
    fetch(`/api/articles?runId=${runId}`)
      .then((r) => (r.ok ? (r.json() as Promise<{ articles: ArticleSummary[] }>) : null))
      .then((data) => {
        if (live && data)
          setArticles(Object.fromEntries(data.articles.map((a) => [a.candidateId, a])));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [runId, draftCount]);

  /** Opens the editor; the first time, the server creates the article from the AI draft. */
  async function editDraft(draft: ResearchDraft) {
    if (!runId) return;
    const open = (articleId: string) => {
      setTarget(draft.id);
      startNavigation(() => router.push(`/articles/${articleId}`));
    };
    const existing = articles[draft.candidateId];
    if (existing) return open(existing.id);
    setCreating(draft.id);
    setEditError(null);
    const response = await fetch("/api/articles", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ runId, candidateId: draft.candidateId }),
    }).catch(() => null);
    if (response?.status === 401) {
      router.push(
        `/login?expired=1&next=${encodeURIComponent(window.location.pathname + window.location.search)}`,
      );
      return;
    }
    const data = response?.ok ? ((await response.json()) as { id: string }) : null;
    setCreating(null);
    if (!data) return setEditError("Could not open the editor for this draft. Try again.");
    open(data.id);
  }

  return { articles, opening: creating ?? (navigating ? target : null), editError, editDraft };
}
