import { redirect } from "next/navigation";

/** Moved to /runs/[runId] (a run's pages, one job each). */
export default async function OldResearchPage({ params }: PageProps<"/research/[runId]">) {
  const { runId } = await params;
  redirect(`/runs/${runId}`);
}
