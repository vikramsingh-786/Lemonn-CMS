import type { Metadata } from "next";
import { RunView } from "@/features/dashboard/run-view";
import { requireUser } from "@/lib/auth";

export const metadata: Metadata = { title: "Run · Lemonn Newsroom" };

/** Blocking route: it reads the session and the run before rendering. */
export const instant = false;

export default async function RunOverviewPage({ params }: PageProps<"/runs/[runId]">) {
  const { runId } = await params;
  const user = await requireUser(`/runs/${runId}`);
  return <RunView runId={runId} user={user} tab="overview" />;
}
