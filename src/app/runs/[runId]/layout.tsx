import { notFound } from "next/navigation";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { AppShell } from "@/components/layout/app-shell";
import { RunTabs } from "@/features/dashboard/run-tabs";
import { runTitle } from "@/features/research/run-title";
import { requireUser } from "@/lib/auth";

/** Blocking route: an unknown run answers with a real 404 before anything is streamed. */
export const instant = false;

/** A research run's pages: one heading and tabs, each tab one job. */
export default async function RunLayout({ params, children }: LayoutProps<"/runs/[runId]">) {
  const { runId } = await params;
  await requireUser(`/runs/${runId}`);
  const title = await runTitle(runId);
  if (!title) notFound();
  return (
    <AppShell>
      <div className="flex flex-col gap-3">
        <Link
          href="/runs"
          className="inline-flex w-fit items-center gap-1.5 rounded text-sm text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <ArrowLeft aria-hidden className="size-4" />
          Runs
        </Link>
        <div>
          <h1 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">
            Research run
          </h1>
          <p className="mt-2 text-sm text-muted-foreground sm:text-base">{title}</p>
        </div>
      </div>
      <RunTabs runId={runId} />
      {children}
    </AppShell>
  );
}
