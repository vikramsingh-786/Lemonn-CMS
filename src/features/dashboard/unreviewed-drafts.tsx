"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, LoaderCircle } from "lucide-react";
import type { UnreviewedDraft } from "@/features/articles/types";
import { formatIst } from "./format";

/**
 * Home: drafts of the runs since yesterday that nobody has opened yet, newest run first. Opening
 * one creates its article, as on a run's drafts page.
 */
export function UnreviewedDrafts({
  drafts,
  canEdit,
}: {
  drafts: UnreviewedDraft[];
  canEdit: boolean;
}) {
  const router = useRouter();
  const [opening, setOpening] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, startNavigation] = useTransition();
  if (drafts.length === 0) return null;

  async function open(draft: UnreviewedDraft) {
    setOpening(draft.candidateId);
    setError(null);
    const response = await fetch("/api/articles", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ runId: draft.runId, candidateId: draft.candidateId }),
    }).catch(() => null);
    if (response?.status === 401) {
      router.push(`/login?expired=1&next=${encodeURIComponent(window.location.pathname)}`);
      return;
    }
    const data = response?.ok ? ((await response.json()) as { id: string }) : null;
    if (!data) {
      setOpening(null);
      setError("Could not open the editor for this draft. Try again.");
      return;
    }
    startNavigation(() => router.push(`/articles/${data.id}`));
  }

  return (
    <section
      aria-labelledby="unreviewed-heading"
      className="surface-raised rounded-lg border border-border bg-card"
    >
      <div className="border-b border-border px-5 py-4 sm:px-6 sm:py-5">
        <h2 id="unreviewed-heading" className="font-display text-lg font-semibold tracking-tight">
          Not reviewed yet{" "}
          <span className="text-muted-foreground tabular-nums">{drafts.length}</span>
        </h2>
        <p className="mt-1.5 max-w-prose text-sm text-muted-foreground">
          AI drafts from runs since yesterday that nobody has opened. Unopened drafts are removed
          with their run by the automatic cleanup, so review them soon.
        </p>
        {error && (
          <p role="alert" className="mt-2 text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
      <ol className="divide-y divide-border">
        {drafts.map((d) => {
          const busy = opening === d.candidateId;
          return (
            <li
              key={`${d.runId}:${d.candidateId}`}
              className="flex items-center gap-3 px-5 py-3 sm:px-6"
            >
              <div className="min-w-0 flex-1">
                <p className="line-clamp-2 text-sm font-medium">{d.headline}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {[d.category, `Run of ${formatIst(d.runCreatedAt)}`].filter(Boolean).join(" · ")}
                </p>
              </div>
              {canEdit ? (
                <button
                  type="button"
                  onClick={() => void open(d)}
                  disabled={opening !== null}
                  className="pill-raised inline-flex shrink-0 items-center gap-1.5 rounded-full bg-muted px-3.5 py-1.5 text-xs font-medium transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-60"
                >
                  {busy ? (
                    <LoaderCircle aria-hidden className="size-3.5 animate-spin" />
                  ) : (
                    <ArrowRight aria-hidden className="size-3.5" />
                  )}
                  {busy ? "Opening…" : "Review"}
                </button>
              ) : (
                <Link
                  href={`/articles/runs/${d.runId}`}
                  className="shrink-0 text-xs font-medium underline-offset-2 hover:underline"
                >
                  View run
                </Link>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
