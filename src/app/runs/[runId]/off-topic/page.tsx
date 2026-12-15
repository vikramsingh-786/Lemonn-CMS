import type { Metadata } from "next";
import { RunView } from "@/features/dashboard/run-view";
import { requireUser } from "@/lib/auth";

export const metadata: Metadata = { title: "Off-topic · Lemonn Newsroom" };

/** Blocking route: it reads the session and the run before rendering. */
export const instant = false;

export default async function RunOffTopicPage({ params }: PageProps<"/runs/[runId]/off-topic">) {
  const { runId } = await params;
  const user = await requireUser(`/runs/${runId}/off-topic`);
  return <RunView runId={runId} user={user} tab="off-topic" />;
}
