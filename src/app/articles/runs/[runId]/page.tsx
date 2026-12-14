import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AppShell } from "@/components/layout/app-shell";
import { RunDrafts } from "@/features/dashboard/run-drafts";
import { runTitle } from "@/features/research/run-title";
import { requireUser } from "@/lib/auth";

export const metadata: Metadata = { title: "Drafts · Lemonn Newsroom" };

/** Blocking route: an unknown run answers with a real 404 before anything is streamed. */
export const instant = false;

/** One research run's drafts only (the Drafts button of its card on /articles). */
export default async function RunDraftsPage({ params }: PageProps<"/articles/runs/[runId]">) {
  const { runId } = await params;
  const user = await requireUser(`/articles/runs/${runId}`);
  const title = await runTitle(runId);
  if (!title) notFound();
  return (
    <AppShell>
      <RunDrafts runId={runId} user={user} title={title} />
    </AppShell>
  );
}
