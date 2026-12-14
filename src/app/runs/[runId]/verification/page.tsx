import type { Metadata } from "next";
import { RunView } from "@/features/dashboard/run-view";
import { requireUser } from "@/lib/auth";

export const metadata: Metadata = { title: "Verification · Lemonn Newsroom" };

export default async function RunVerificationPage({
  params,
}: PageProps<"/runs/[runId]/verification">) {
  const { runId } = await params;
  const user = await requireUser(`/runs/${runId}/verification`);
  return <RunView runId={runId} user={user} tab="verification" />;
}
