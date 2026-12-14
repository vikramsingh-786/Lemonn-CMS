import { redirect } from "next/navigation";

/** Moved to /runs/[runId] (a run's pages, one job each). */
/** Blocking route: it reads the session and the run before rendering. */
export const instant = false;

export default async function OldResearchPage({ params }: PageProps<"/research/[runId]">) {
  const { runId } = await params;
  redirect(`/runs/${runId}`);
}
