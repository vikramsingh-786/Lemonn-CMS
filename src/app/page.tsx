import { Suspense } from "react";
import { homeArticles, listUnreviewedDrafts } from "@/features/articles/store";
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
  const next = worker ? nextSlot(new Date(), env.RESEARCH_SCHEDULE, env.RESEARCH_DAYS) : null;
  const [defaultSources, articles, unreviewed] = await Promise.all([
    configuredSources(),
    homeArticles(),
    listUnreviewedDrafts(),
  ]);
  return (
    <Dashboard
      user={user}
      defaultSources={defaultSources}
      background={{ worker, nextRun: next && `${next.time} IST ${next.day}` }}
      counts={articles.counts}
      unreviewed={unreviewed}
      queue={{ editing: articles.editing, toSend: articles.toSend }}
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
