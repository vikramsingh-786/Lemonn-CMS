import type { Metadata } from "next";
import { Suspense } from "react";
import { AppShell } from "@/components/layout/app-shell";
import { Badge } from "@/components/ui/badge";
import { formatIst } from "@/features/dashboard/format";
import { companyListStatus } from "@/features/research/companies";
import { configuredSources } from "@/features/research/source-settings";
import { requireUser } from "@/lib/auth";
import { can } from "@/lib/roles";
import { AdminTabs } from "../admin-tabs";
import { CompanyUpload } from "./company-upload";
import { DefaultSwitch } from "./default-switch";

export const metadata: Metadata = { title: "Sources · Lemonn Newsroom" };

async function SourcesList() {
  const me = await requireUser("/admin/sources");
  if (!can(me.role, "sources:manage"))
    return (
      <p role="alert" className="rounded-2xl bg-muted px-4 py-3 text-sm text-muted-foreground">
        Only admins can change the default sources.
      </p>
    );
  const sources = await configuredSources();
  return (
    <section className="surface-raised rounded-lg border border-border bg-card">
      <ul className="divide-y divide-border">
        {sources.map((s) => (
          <li key={s.id} className="flex items-start gap-4 px-5 py-4 sm:px-6">
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                {s.name}
                <Badge variant={s.paidSearch ? "warning" : "neutral"}>
                  {s.paidSearch ? "Paid search" : "News sitemap · free"}
                </Badge>
              </p>
              <p className="mt-0.5 font-mono text-xs break-all text-muted-foreground">{s.domain}</p>
              {s.note && <p className="mt-1 text-xs text-muted-foreground">{s.note}</p>}
            </div>
            <DefaultSwitch id={s.id} name={s.name} enabled={s.enabled} />
          </li>
        ))}
      </ul>
    </section>
  );
}

async function CompanyList() {
  const me = await requireUser("/admin/sources");
  if (!can(me.role, "sources:manage")) return null;
  const { count, updatedAt } = await companyListStatus();
  return (
    <section className="surface-raised rounded-lg border border-border bg-card px-5 py-4 sm:px-6">
      <h2 className="text-sm font-medium">Listed companies</h2>
      <p className="mt-1 max-w-2xl text-xs text-muted-foreground">
        {count > 0 && updatedAt
          ? `${count} companies, last changed ${formatIst(updatedAt.toISOString())}. `
          : "No company list yet. "}
        Verification uses it to remember each company&apos;s validated official website, so later
        runs don&apos;t search for it again. Download NSE&apos;s equity list (EQUITY_L.csv) from
        nseindia.com and import it here; refreshing it monthly is enough.
      </p>
      <div className="mt-3">
        <CompanyUpload />
      </div>
    </section>
  );
}

export default function SourcesPage() {
  return (
    <AppShell>
      <AdminTabs active="/admin/sources" />
      <div>
        <h1 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">Sources</h1>
        <p className="mt-2 max-w-2xl text-sm text-muted-foreground sm:text-base">
          Which news sources are on when anyone opens the dashboard. Editors can still switch
          sources for one run. Changes save at once.
        </p>
      </div>
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading sources…</p>}>
        <SourcesList />
      </Suspense>
      <Suspense fallback={null}>
        <CompanyList />
      </Suspense>
    </AppShell>
  );
}
