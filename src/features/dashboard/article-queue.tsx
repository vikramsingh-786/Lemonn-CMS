import Link from "next/link";
import { ArrowRight, Clock } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { ArticleSummary } from "@/features/articles/types";
import { formatIst } from "./format";

/** News older than this is stale for search (Google News favours the last day). */
const STALE_HOURS = 24;

/** "3 h ago", "2 days ago". */
export function ageOf(iso: string, now = Date.now()): { label: string; stale: boolean } {
  const hours = Math.max(0, (now - Date.parse(iso)) / 3_600_000);
  const label =
    hours < 1
      ? "under an hour ago"
      : hours < 24
        ? `${Math.floor(hours)} h ago`
        : `${Math.floor(hours / 24)} day${Math.floor(hours / 24) === 1 ? "" : "s"} ago`;
  return { label, stale: hours >= STALE_HOURS };
}

/**
 * One Home queue of articles with one action each: continue editing, or send (approved ones). An
 * approved article older than a day is marked stale: its news may be too old to publish.
 */
export function ArticleQueue({
  id,
  title,
  note,
  articles,
  action,
  viewAll,
}: {
  id: string;
  title: string;
  note: string;
  articles: ArticleSummary[];
  /** The button on each row. */
  action: string;
  /** The full list on /articles. */
  viewAll: string;
}) {
  if (articles.length === 0) return null;
  const shown = articles.slice(0, 5);
  return (
    <section
      aria-labelledby={id}
      className="surface-raised rounded-lg border border-border bg-card"
    >
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-border px-5 py-4 sm:px-6">
        <div>
          <h2 id={id} className="font-display text-lg font-semibold tracking-tight">
            {title} <span className="text-muted-foreground tabular-nums">{articles.length}</span>
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">{note}</p>
        </div>
        {articles.length > shown.length && (
          <Link href={viewAll} className="text-sm font-medium underline-offset-2 hover:underline">
            See all {articles.length}
          </Link>
        )}
      </div>
      <ol className="divide-y divide-border">
        {shown.map((a) => {
          const since = a.approvedAt ?? a.updatedAt;
          const age = ageOf(since);
          return (
            <li key={a.id} className="flex items-center gap-3 px-5 py-3 sm:px-6">
              <div className="min-w-0 flex-1">
                <p className="line-clamp-2 text-sm font-medium">{a.headline}</p>
                <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                  <span>{a.category}</span>
                  <span title={formatIst(since)} suppressHydrationWarning>
                    {a.approvedAt ? "Approved" : "Edited"} {age.label}
                  </span>
                  {a.approvedAt && age.stale && (
                    <Badge variant="warning">
                      <Clock aria-hidden className="size-3" />
                      Over a day old
                    </Badge>
                  )}
                </p>
              </div>
              <Link
                href={`/articles/${a.id}`}
                className="pill-raised inline-flex shrink-0 items-center gap-1.5 rounded-full bg-muted px-3.5 py-1.5 text-xs font-medium transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                <ArrowRight aria-hidden className="size-3.5" />
                {action}
              </Link>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
