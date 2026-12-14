import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AppShell } from "@/components/layout/app-shell";
import { formatIst } from "@/features/dashboard/format";
import { RunDrafts } from "@/features/dashboard/run-drafts";
import { isRunId } from "@/features/research/run-store";
import { SCHEDULE_NAME } from "@/features/research/schedule";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";

export const metadata: Metadata = { title: "Drafts · Lemonn Newsroom" };

/** Blocking route: an unknown run answers with a real 404 before anything is streamed. */
export const instant = false;

/** One research run's drafts only (the Drafts button of its card on /articles). */
export default async function RunDraftsPage({ params }: PageProps<"/articles/runs/[runId]">) {
  const { runId } = await params;
  const user = await requireUser(`/articles/runs/${runId}`);
  const run = isRunId(runId)
    ? await db().researchRun.findUnique({
        where: { id: runId },
        select: { createdAt: true, createdBy: { select: { name: true } } },
      })
    : null;
  if (!run) notFound();
  // Only the one field: a run's data holds every story and draft.
  const [row] = await db().$queryRaw<{ startedBy: string | null }[]>`
    SELECT data->>'startedBy' AS "startedBy" FROM "ResearchRun" WHERE id = ${runId}::uuid`;
  const by =
    run.createdBy?.name ?? (row?.startedBy === SCHEDULE_NAME ? "Scheduled" : row?.startedBy);
  const title = [formatIst(run.createdAt.toISOString()), by].filter(Boolean).join(" · ");
  return (
    <AppShell>
      <RunDrafts runId={runId} user={user} title={title} />
    </AppShell>
  );
}
