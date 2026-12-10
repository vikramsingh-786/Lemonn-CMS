import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { formatIst } from "@/features/dashboard/format";
import { STAGE_LABEL } from "@/features/dashboard/research-progress";
import type { ApiUsage, BackgroundStatus } from "@/features/research/background";
import type { RunStage } from "@/features/research/types";

/** Rupees, with the dollars it was worked out from: "₹1,234 ($12.85)". */
function money(usd: number, usdInr: number): string {
  const inr = usd * usdInr;
  const rupees = inr.toLocaleString("en-IN", {
    maximumFractionDigits: inr < 100 ? 2 : 0,
    minimumFractionDigits: inr > 0 && inr < 100 ? 2 : 0,
  });
  return `₹${rupees} ($${usd.toFixed(2)})`;
}

/** An IST day "2026-12-10" as "10 Dec". */
const shortDay = (day: string) =>
  new Date(`${day}T00:00:00+05:30`).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    timeZone: "Asia/Kolkata",
  });

/** The IST day before "2027-01-10": "2027-01-09". */
const dayBefore = (day: string) =>
  new Date(Date.parse(`${day}T00:00:00Z`) - 24 * 3_600_000).toISOString().slice(0, 10);

const STEP_LABEL: Record<string, string> = {
  discover: "Discover",
  rank: "Rank",
  verify: "Verify",
  draft: "Draft",
  fix: "AI fixes in the editor",
};

function Card({
  title,
  note,
  children,
}: {
  title: string;
  note: string;
  children: React.ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className="surface-raised flex flex-col rounded-lg border border-border bg-card p-4 sm:p-5"
    >
      <h2 className="font-display text-base font-semibold tracking-tight">{title}</h2>
      <p className="mt-1 text-xs text-muted-foreground">{note}</p>
      {/* Grows to the row's height (the cards sit side by side), so a short card has no empty foot. */}
      <div className="mt-3 flex flex-1 flex-col">{children}</div>
    </section>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1 py-4 sm:grid-cols-[11rem_1fr] sm:gap-4">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 font-medium">{children}</dd>
    </div>
  );
}

/** Admins: whether research runs by itself (worker, schedule, trigger) and the paid API calls used. */
export function BackgroundPanel({ status, usage }: { status: BackgroundStatus; usage: ApiUsage }) {
  const last = status.lastScheduled;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card
        title="Background"
        note="Runs that continue with no page open, and the ones that start at set times."
      >
        <dl className="mb-4 divide-y divide-border text-sm sm:text-base">
          <Row label="Research runs">
            {status.worker ? (
              <Badge variant="success">Background worker</Badge>
            ) : (
              <Badge variant="neutral">Only while their page is open</Badge>
            )}
          </Row>
          {status.worker && (
            <>
              <Row label="Schedule">
                {status.schedule.length > 0 ? (
                  <span className="tabular-nums">
                    {status.schedule.join(" · ")} IST
                    <span className="text-muted-foreground">
                      {" "}
                      · at most {status.maxPerDay} a day
                    </span>
                  </span>
                ) : (
                  <span className="text-muted-foreground">
                    No scheduled runs (set RESEARCH_SCHEDULE)
                  </span>
                )}
              </Row>
              {status.next && (
                <Row label="Next scheduled run">
                  <span className="tabular-nums">
                    {status.next.time} IST {status.next.day}
                  </span>
                </Row>
              )}
              {last && (
                <Row label="Last scheduled run">
                  <span className="tabular-nums">{last.slot} IST</span>
                  {last.runId ? (
                    <>
                      {" · "}
                      <Link
                        href={`/research/${last.runId}?from=runs`}
                        className="underline-offset-2 hover:underline"
                      >
                        {last.stage ? (STAGE_LABEL[last.stage as RunStage] ?? last.stage) : "Run"}
                      </Link>
                    </>
                  ) : (
                    <span className="text-muted-foreground">
                      {" "}
                      · skipped (another run was going, or the daily limit was reached)
                    </span>
                  )}
                </Row>
              )}
              <Row label="Trigger last called">
                <span className="flex flex-wrap items-center gap-2">
                  {status.lastTickAt ? formatIst(status.lastTickAt) : "Never"}
                  <Badge
                    variant={status.tickStale ? "warning" : status.offHours ? "neutral" : "success"}
                  >
                    {status.tickStale ? "Not calling" : status.offHours ? "Off hours" : "Working"}
                  </Badge>
                </span>
              </Row>
            </>
          )}
        </dl>
        {status.tickStale && (
          <p
            role="alert"
            className="mt-auto rounded-2xl bg-warning-soft px-4 py-3 text-sm text-warning"
          >
            The background trigger hasn&apos;t called in over 15 minutes, so runs only move while
            their page is open and scheduled runs won&apos;t start. On cron-job.org, check the job
            is enabled and its history (401 means the CRON_SECRET header doesn&apos;t match).
          </p>
        )}
        {status.offHours && (
          <p className="mt-auto rounded-2xl bg-muted px-4 py-3 text-sm text-muted-foreground">
            The trigger calls only Monday to Friday, 08:00–20:55 IST, so the free database can sleep
            the rest of the time. Runs started now move only while their page is open.
          </p>
        )}
      </Card>

      <Card
        title="API usage"
        note="Paid calls (retries included), kept 40 days even after their run is cleaned up. Today is the IST day."
      >
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="bg-muted text-xs text-muted-foreground">
              <tr>
                {["", "Today", "7 days", "30 days"].map((h) => (
                  <th key={h || "api"} scope="col" className="px-3 py-2 font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border tabular-nums">
              {(
                [
                  ["tavily", "Tavily searches"],
                  ["gemini", "Gemini calls"],
                  ["images", "Gemini images"],
                ] as const
              ).map(([key, label]) => (
                <tr key={key}>
                  <th scope="row" className="px-3 py-2 font-medium">
                    {label}
                  </th>
                  <td className="px-3 py-2">{usage.totals[key].today}</td>
                  <td className="px-3 py-2">{usage.totals[key].week}</td>
                  <td className="px-3 py-2">{usage.totals[key].month}</td>
                </tr>
              ))}
              <tr className="bg-muted">
                <th
                  scope="colgroup"
                  colSpan={4}
                  className="px-3 py-2 text-xs font-medium text-muted-foreground"
                >
                  Money spent (estimate)
                </th>
              </tr>
              {(
                [
                  ["tavily", "Tavily"],
                  ["gemini", "Gemini text"],
                  ["images", "Gemini images"],
                  ["total", "Total"],
                ] as const
              ).map(([key, label]) => (
                <tr key={`spend-${key}`} className={key === "total" ? "font-semibold" : undefined}>
                  <th scope="row" className="px-3 py-2 font-medium">
                    {label}
                  </th>
                  {(["today", "week", "month"] as const).map((w) => (
                    <td key={w} className="px-3 py-2">
                      {money(
                        key === "total"
                          ? usage.spendUsd.tavily[w] +
                              usage.spendUsd.gemini[w] +
                              usage.spendUsd.images[w]
                          : usage.spendUsd[key][w],
                        usage.usdInr,
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-xs text-muted-foreground">
          Counted from{" "}
          <span className="font-medium text-foreground">
            {new Date(`${usage.from}T00:00:00+05:30`).toLocaleDateString("en-IN", {
              day: "numeric",
              month: "short",
              year: "numeric",
              timeZone: "Asia/Kolkata",
            })}
          </span>
          , when the current paid API keys started (API_USAGE_FROM). Money spent is estimated from
          list prices: Tavily $30 per 4,000 searches; Gemini 3.8 Flash $0.75 / $3.75 per million
          tokens in / out until 31 Dec 2026 (then $1.50 / $7.50), 3.5 Flash-Lite $0.30 / $2.50; a
          banner picture about $0.034. Rupees at ₹{usage.usdInr} per dollar (USD_INR). Google AI
          Studio and Tavily show the actual bill.
        </p>
        <p className="mt-3 text-xs text-muted-foreground">
          Tavily this billing month ({shortDay(usage.tavilyMonth.start)} –{" "}
          {shortDay(dayBefore(usage.tavilyMonth.end))}):{" "}
          <span className="font-medium text-foreground tabular-nums">
            {usage.tavilyMonth.used.toLocaleString("en-IN")}
            {usage.tavilyMonth.limit !== null &&
              ` of ${usage.tavilyMonth.limit.toLocaleString("en-IN")}`}
          </span>{" "}
          {usage.tavilyMonth.limit !== null
            ? `(TAVILY_MONTHLY_LIMIT; each run gets an equal share of what is left, and it renews on ${shortDay(usage.tavilyMonth.end)})`
            : "(no TAVILY_MONTHLY_LIMIT set: no monthly cap)"}
        </p>
        {usage.byStage.length > 0 && (
          <p className="mt-3 text-xs text-muted-foreground">
            30 days by step:{" "}
            {usage.byStage
              .map(
                (s) =>
                  `${STEP_LABEL[s.stage] ?? s.stage} ${s.tavily} search${s.tavily === 1 ? "" : "es"}, ${s.gemini} Gemini`,
              )
              .join(" · ")}
          </p>
        )}
      </Card>
    </div>
  );
}
