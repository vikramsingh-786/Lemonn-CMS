import type { Metadata } from "next";
import { RunView } from "@/features/dashboard/run-view";
import { requireUser } from "@/lib/auth";

export const metadata: Metadata = { title: "Stories · Lemonn Newsroom" };

/** Blocking route: it reads the session and the run before rendering. */
export const instant = false;

export default async function RunStoriesPage({ params }: PageProps<"/runs/[runId]/stories">) {
  const { runId } = await params;
  const user = await requireUser(`/runs/${runId}/stories`);
  return <RunView runId={runId} user={user} tab="stories" />;
}
