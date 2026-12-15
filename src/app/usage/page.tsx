import type { Metadata } from "next";
import { Suspense } from "react";
import { AppShell } from "@/components/layout/app-shell";
import { apiUsage } from "@/features/research/background";
import { requireUser } from "@/lib/auth";
import { can } from "@/lib/roles";
import { UsageCard } from "../settings/background-cards";

export const metadata: Metadata = { title: "Usage · Lemonn Newsroom" };

async function Usage() {
  const me = await requireUser("/usage");
  if (!can(me.role, "runs:manage"))
    return (
      <p role="alert" className="rounded-2xl bg-muted px-4 py-3 text-sm text-muted-foreground">
        Only admins can see API usage and spending.
      </p>
    );
  return <UsageCard usage={await apiUsage()} />;
}

/** The paid API calls research and the editor used, and what they cost. */
export default function UsagePage() {
  return (
    <AppShell>
      <div>
        <h1 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">Usage</h1>
        <p className="mt-2 max-w-2xl text-sm text-muted-foreground sm:text-base">
          Paid API calls and what they cost: Tavily searches, Gemini text and Gemini images.
        </p>
      </div>
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading usage…</p>}>
        <Usage />
      </Suspense>
    </AppShell>
  );
}
