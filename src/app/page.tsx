import { Suspense } from "react";
import { AppShell } from "@/components/layout/app-shell";
import { Dashboard } from "@/features/dashboard/dashboard";
import { nextSlot } from "@/features/research/schedule";
import { configuredSources } from "@/features/research/source-settings";
import { requireUser } from "@/lib/auth";
import { workerEnv } from "@/lib/env";

async function Home() {
  const user = await requireUser("/");
  const env = workerEnv();
  const worker = env.RESEARCH_DRIVER === "worker";
  const next = worker ? nextSlot(new Date(), env.RESEARCH_SCHEDULE) : null;
  return (
    <Dashboard
      user={user}
      defaultSources={await configuredSources()}
      background={{ worker, nextRun: next && `${next.time} IST ${next.day}` }}
    />
  );
}

export default function HomePage() {
  return (
    <AppShell>
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading dashboard…</p>}>
        <Home />
      </Suspense>
    </AppShell>
  );
}
