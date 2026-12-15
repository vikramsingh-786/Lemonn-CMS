import type { Metadata } from "next";
import { Suspense } from "react";
import { AppShell } from "@/components/layout/app-shell";
import { formatIst } from "@/features/dashboard/format";
import { companyListStatus } from "@/features/research/companies";
import { officialFeedStatus, type FeedStatus } from "@/features/research/official-index";
import { configuredOfficialSources, configuredSources } from "@/features/research/source-settings";
import type { ConfiguredSource } from "@/features/research/types";
import { requireUser } from "@/lib/auth";
import { can } from "@/lib/roles";
import { SettingsTabs } from "../settings-tabs";
import { CompanyUpload } from "./company-upload";
import { DefaultSwitch } from "./default-switch";

export const metadata: Metadata = { title: "Sources · Lemonn Newsroom" };

async function SourcesList() {
  const me = await requireUser("/settings/sources");
  if (!can(me.role, "sources:manage"))
    return (
      <p role="alert" className="rounded-2xl bg-muted px-4 py-3 text-sm text-muted-foreground">
        Only admins can change the default sources.
      </p>
    );
  const [news, official, feeds] = await Promise.all([
    configuredSources(),
    configuredOfficialSources(),
    officialFeedStatus().catch(() => [] as FeedStatus[]),
  ]);
  // Side by side from laptop width; the shorter card keeps its own height.
  return (
    <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
      <SourceGroup title="News sites" sources={news} />
      <SourceGroup title="Official sources" sources={official} feeds={feeds} />
    </div>
  );
}

function SourceGroup({
  title,
  sources,
  feeds = [],
}: {
  title: string;
  sources: ConfiguredSource[];
  /** Official feeds' last reads, shown under their source (official-<source> ids). */
  feeds?: FeedStatus[];
}) {
  return (
    <section className="surface-raised rounded-lg border border-border bg-card">
      <h2 className="border-b border-border px-5 py-3 text-sm font-medium sm:px-6">
        {title}
        <span className="ml-2 text-xs font-normal text-muted-foreground">
          {sources.filter((s) => s.enabled).length} of {sources.length} on
        </span>
      </h2>
      <ul className="divide-y divide-border">
        {sources.map((s) => (
          <li key={s.id} className="flex items-start gap-4 px-5 py-4 sm:px-6">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">{s.name}</p>
              <p className="mt-0.5 font-mono text-xs break-all text-muted-foreground">{s.domain}</p>
              {s.note && <p className="mt-1 text-xs text-muted-foreground">{s.note}</p>}
              {feeds
                .filter((f) => `official-${f.source}` === s.id)
                .map((f) => (
                  <FeedLine key={f.id} feed={f} />
                ))}
            </div>
            <DefaultSwitch id={s.id} name={s.name} enabled={s.enabled} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** One feed's last read: when it last worked, entries from the last day, or its error. */
function FeedLine({ feed }: { feed: FeedStatus }) {
  const failing = feed.lastError !== null;
  return (
    <p className={`mt-1 text-xs ${failing ? "text-destructive" : "text-muted-foreground"}`}>
      <span className="font-medium">{feed.label}:</span>{" "}
      {feed.lastPolledAt === null
        ? "not read yet."
        : failing
          ? `last read failed (${feed.lastError})${feed.lastSuccessAt ? `; last worked ${formatIst(feed.lastSuccessAt)}` : "; never worked"}.`
          : `read ${feed.lastSuccessAt ? formatIst(feed.lastSuccessAt) : "never"}, ${feed.lastDay} ${feed.lastDay === 1 ? "entry" : "entries"} in the last 24 hours.`}
    </p>
  );
}

async function CompanyList() {
  const me = await requireUser("/settings/sources");
  if (!can(me.role, "sources:manage")) return null;
  const { count, big, updatedAt } = await companyListStatus();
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
      <p className="mt-2 max-w-2xl text-xs text-muted-foreground">
        <span className="font-medium text-foreground">
          {big > 0 ? `${big} big companies.` : "No big companies yet."}
        </span>{" "}
        Only big companies&apos; NSE and BSE filings become stories. Import the Nifty 500 list
        (ind_nifty500list.csv from niftyindices.com) here too; the importer tells the two files
        apart. Refresh it when the index changes (twice a year).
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
      <SettingsTabs active="/settings/sources" />
      <div>
        <h1 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">Sources</h1>
        <p className="mt-2 max-w-2xl text-sm text-muted-foreground sm:text-base">
          Which sources research reads: eight news sites and four official sources. News sites
          switched on here are on when anyone opens the dashboard, and editors can still switch them
          for one run; official sources apply to every run. Changes save at once.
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
