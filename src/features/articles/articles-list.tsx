"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowRight, Clock, FileText, ImageIcon, Search, Send, TriangleAlert } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { ageOf } from "@/features/dashboard/article-queue";
import { formatIst } from "@/features/dashboard/format";
import { cn } from "@/lib/utils";
import { listView, type ListView } from "./list-view";
import { STATUS_LABEL, type ArticleSummary } from "./types";
import { sendArticle } from "./wordpress-send";

type Report = {
  kind: "info" | "error";
  text: string;
  failures: { id: string; headline: string; message: string }[];
};

/**
 * The list's tabs (22 Dec 2026): Published = sent to WordPress, Unpublished = drafts still being
 * edited, Ready to send = approved and not (or no longer) in WordPress.
 */
const FILTERS: { value: ListView | "all"; label: string; empty: string }[] = [
  { value: "all", label: "All", empty: "Articles will appear here." },
  { value: "sent", label: "Published", empty: "No article has been published to WordPress yet." },
  {
    value: "draft",
    label: "Unpublished",
    empty: "No draft is waiting: every article is approved or rejected.",
  },
  {
    value: "to_send",
    label: "Ready to send",
    empty: "Nothing to send: every approved article is in WordPress and unchanged.",
  },
  { value: "rejected", label: "Rejected", empty: "No rejected articles." },
];

/**
 * Every edited article across research runs, newest edit first, filterable by where it stands:
 * in editing, approved and still to send to WordPress, already in WordPress, or rejected.
 */
export function ArticlesList({
  articles,
  canPublish = false,
  wordpress = "not_configured",
  canEdit = false,
  images = false,
  initialFilter = "all",
  paidImages = false,
}: {
  articles: ArticleSummary[];
  /** Pictures are made by Gemini and paid from its credits (not template cards). */
  paidImages?: boolean;
  /** The filter shown first (from ?view=). */
  initialFilter?: ListView | "all";
  /** Editors and admins: may generate banner images. */
  canEdit?: boolean;
  /** Banner images can be generated (Cloudflare Workers AI is set up). */
  images?: boolean;
  /** Admins: may send approved articles to WordPress. */
  canPublish?: boolean;
  /** Who sends to WordPress (WORDPRESS_SEND_FROM), or not_configured. */
  wordpress?: "browser" | "server" | "not_configured";
}) {
  const [filter, setFilter] = useState<ListView | "all">(initialFilter);
  const [query, setQuery] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const router = useRouter();
  // Approved and never sent, or changed since it was sent.
  const toSend = articles.filter((a) => a.needsSend);
  // Approved and without a banner image yet, or with one in an older style.
  const toImage = articles.filter((a) => a.status === "ready" && (!a.hasImage || a.oldImage));
  const oldImages = toImage.filter((a) => a.hasImage).length;
  const [imaging, setImaging] = useState<{ done: number; total: number } | null>(null);
  const [confirmingImages, setConfirmingImages] = useState(false);
  // Leaving the page stops a bulk job (it runs in this browser): the browser asks first.
  const busy = imaging !== null || progress !== null;
  useEffect(() => {
    if (!busy) return;
    const stay = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", stay);
    return () => window.removeEventListener("beforeunload", stay);
  }, [busy]);

  /** Generates a banner image for each approved article without one, one at a time. */
  async function generateAll() {
    setConfirmingImages(false);
    setReport(null);
    let made = 0;
    let stopped: string | null = null;
    const failures: Report["failures"] = [];
    for (const [i, a] of toImage.entries()) {
      setImaging({ done: i, total: toImage.length });
      const response = await fetch(`/api/articles/${a.id}/image`, { method: "POST" }).catch(
        () => null,
      );
      if (response?.ok) {
        made++;
        continue;
      }
      const data = (await response?.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;
      failures.push({
        id: a.id,
        headline: a.headline,
        message:
          data?.error?.message ??
          (response?.status === 504
            ? "Generating took too long. Try again."
            : response
              ? `Generating failed (${response.status}).`
              : "Could not reach the server."),
      });
      // Not set up, or the day's free allowance is used up: the rest would fail the same way.
      if (!response || response.status === 503 || /allowance/i.test(data?.error?.message ?? "")) {
        stopped = `Stopped after this error; ${toImage.length - i - 1} not tried.`;
        break;
      }
    }
    setImaging(null);
    setReport({
      kind: failures.length > 0 ? "error" : "info",
      text: [
        `Generated ${made} of ${toImage.length} banner images. Open each article to check it; Regenerate there if one doesn't fit.`,
        stopped,
      ]
        .filter(Boolean)
        .join(" "),
      failures,
    });
    router.refresh();
  }

  /** Sends every approved article that needs it, one at a time, then refreshes the list. */
  async function sendAll() {
    if (wordpress === "not_configured") return;
    setConfirming(false);
    setReport(null);
    let sent = 0;
    let fieldIssues = 0;
    let dryRun = false;
    let stopped: string | null = null;
    const failures: Report["failures"] = [];
    for (const [i, a] of toSend.entries()) {
      setProgress({ done: i, total: toSend.length });
      const outcome = await sendArticle(a.id, a.version, wordpress);
      if (outcome.kind === "sent") {
        sent++;
        if (outcome.fieldsNote) fieldIssues++;
      } else if (outcome.kind === "dry_run") {
        dryRun = true;
      } else if (outcome.kind === "needs_login") {
        stopped =
          "No WordPress login is saved in this browser. Open any approved article, click Send to WordPress once to enter it, then try again.";
        break;
      } else {
        failures.push({ id: a.id, headline: a.headline, message: outcome.message });
        // Unreachable, firewall or refused login: the rest would fail the same way.
        if (outcome.blocking) {
          stopped = `Stopped after this error; ${toSend.length - i - 1} not tried.`;
          break;
        }
      }
    }
    setProgress(null);
    setReport({
      kind: failures.length > 0 || stopped || fieldIssues > 0 ? "error" : "info",
      text: dryRun
        ? "Dry run: nothing was sent. The exact requests are in the browser console (F12 → Console)."
        : [
            `Sent ${sent} of ${toSend.length} to WordPress.`,
            fieldIssues > 0 &&
              `${fieldIssues} saved without their SEO fields (see each article's History).`,
            stopped,
          ]
            .filter(Boolean)
            .join(" "),
      failures,
    });
    router.refresh();
  }
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const visible = (
    filter === "all" ? articles : articles.filter((a) => listView(a) === filter)
  ).filter((a) => words.every((w) => `${a.headline} ${a.category}`.toLowerCase().includes(w)));
  const count = (f: ListView | "all") =>
    f === "all" ? articles.length : articles.filter((a) => listView(a) === f).length;

  return (
    <section className="surface-raised rounded-lg border border-border bg-card">
      <div className="flex flex-col gap-3 border-b border-border px-5 py-4 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div role="group" aria-label="Filter by status" className="flex flex-wrap gap-2">
            {FILTERS.map((f) => (
              <button
                key={f.value}
                type="button"
                aria-pressed={filter === f.value}
                onClick={() => {
                  setFilter(f.value);
                  // Keep the filter in the URL, so a refresh or a shared link shows the same list.
                  const url = f.value === "all" ? "/articles" : `/articles?view=${f.value}`;
                  window.history.replaceState(null, "", url);
                }}
                className={cn(
                  "pill-raised inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                  filter === f.value
                    ? "bg-foreground text-background"
                    : "bg-muted text-muted-foreground hover:text-foreground",
                )}
              >
                {f.label}
                <span className="tabular-nums opacity-70">{count(f.value)}</span>
              </button>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            {canEdit && images && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setConfirmingImages(true)}
                disabled={toImage.length === 0 || imaging !== null || progress !== null}
                title={
                  toImage.length === 0
                    ? "Every approved article has a current banner image"
                    : undefined
                }
              >
                <ImageIcon aria-hidden />
                {imaging
                  ? `Generating ${imaging.done + 1} of ${imaging.total}…`
                  : `Generate images (${toImage.length})`}
              </Button>
            )}
            {canPublish && (
              <Button
                size="sm"
                onClick={() => setConfirming(true)}
                disabled={
                  wordpress === "not_configured" ||
                  toSend.length === 0 ||
                  progress !== null ||
                  imaging !== null
                }
                title={
                  wordpress === "not_configured"
                    ? "WordPress isn't connected yet (WORDPRESS_* settings)"
                    : toSend.length === 0
                      ? "Every approved article is already in WordPress"
                      : undefined
                }
              >
                <Send aria-hidden />
                {progress
                  ? `Sending ${progress.done + 1} of ${progress.total}…`
                  : `Send all approved (${toSend.length})`}
              </Button>
            )}
          </div>
        </div>
        <label className="relative block max-w-md">
          <span className="sr-only">Search articles</span>
          <Search
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by headline or category"
            className="pill-inset h-10 w-full rounded-full bg-background/60 pr-4 pl-10 text-sm placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          />
        </label>
        {report && (
          <div
            role={report.kind === "error" ? "alert" : "status"}
            className="rounded-2xl bg-muted px-4 py-3 text-sm"
          >
            <p className={report.kind === "error" ? "text-warning" : undefined}>{report.text}</p>
            {report.failures.length > 0 && (
              <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
                {report.failures.map((f) => (
                  <li key={f.id} className="flex gap-1.5">
                    <TriangleAlert aria-hidden className="mt-0.5 size-3 shrink-0 text-warning" />
                    <span>
                      <Link
                        href={`/articles/${f.id}`}
                        className="font-medium text-foreground hover:underline"
                      >
                        {f.headline}
                      </Link>{" "}
                      · {f.message}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
      {visible.length === 0 ? (
        <div className="flex flex-col items-center px-6 py-14 text-center">
          <span className="grid size-10 place-items-center rounded-full bg-muted text-muted-foreground">
            <FileText aria-hidden className="size-5" />
          </span>
          <h2 className="mt-3 text-sm font-semibold">
            {articles.length === 0
              ? "No articles yet"
              : words.length > 0
                ? "No article matches"
                : "Nothing in this view"}
          </h2>
          <p className="mt-1 max-w-sm text-sm text-muted-foreground">
            {articles.length === 0
              ? "Open a draft from the Dashboard and press Review; it appears here as an article."
              : words.length > 0
                ? "Try fewer or different words."
                : FILTERS.find((f) => f.value === filter)?.empty}
          </p>
        </div>
      ) : (
        <ul className="divide-y divide-border">
          {visible.map((a) => (
            <li key={a.id}>
              <Link
                href={`/articles/${a.id}`}
                className="group flex items-center gap-4 px-5 py-4 transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset sm:px-6"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <Badge
                      variant={
                        a.status === "ready"
                          ? "success"
                          : a.status === "rejected"
                            ? "neutral"
                            : "warning"
                      }
                    >
                      {STATUS_LABEL[a.status]}
                    </Badge>
                    <Badge variant="outline">{a.category}</Badge>
                    {a.wordpressStatus !== null && !a.needsSend && (
                      <Badge variant="neutral">WordPress · {a.wordpressStatus || "sent"}</Badge>
                    )}
                    {a.needsSend && a.wordpressStatus !== null && (
                      <Badge variant="warning">
                        {a.sendReason === "image" ? "New image, not sent" : "Changed since sent"}
                      </Badge>
                    )}
                    {images && a.status === "ready" && !a.hasImage && (
                      <Badge variant="outline">No image</Badge>
                    )}
                    {images && a.status === "ready" && a.oldImage && (
                      <Badge variant="outline">Old image style</Badge>
                    )}
                    <span
                      className="text-muted-foreground"
                      title={formatIst(a.approvedAt ?? a.updatedAt)}
                      suppressHydrationWarning
                    >
                      {a.approvedAt
                        ? `Approved ${ageOf(a.approvedAt).label} by ${a.approvedByName ?? "a removed account"}`
                        : `Edited ${ageOf(a.updatedAt).label}${a.updatedByName ? ` by ${a.updatedByName}` : ""}`}
                    </span>
                    {a.needsSend && a.approvedAt && ageOf(a.approvedAt).stale && (
                      <Badge variant="warning">
                        <Clock aria-hidden className="size-3" />
                        Over a day old: still news?
                      </Badge>
                    )}
                  </div>
                  <p className="mt-1.5 line-clamp-2 font-medium">{a.headline}</p>
                </div>
                <ArrowRight
                  aria-hidden
                  className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5"
                />
              </Link>
            </li>
          ))}
        </ul>
      )}
      <Dialog
        open={confirmingImages}
        onClose={() => setConfirmingImages(false)}
        title={`Generate ${toImage.length} banner image${toImage.length === 1 ? "" : "s"}?`}
        actions={
          <>
            <Button variant="outline" onClick={() => setConfirmingImages(false)}>
              Cancel
            </Button>
            <Button onClick={() => void generateAll()}>
              <ImageIcon aria-hidden />
              Generate {toImage.length}
            </Button>
          </>
        }
      >
        {toImage.length - oldImages > 0 &&
          `${toImage.length - oldImages} approved article${toImage.length - oldImages === 1 ? " has" : "s have"} no image yet. `}
        {oldImages > 0 &&
          `${oldImages} ${oldImages === 1 ? "has an image" : "have images"} in the old style (people, drawn text or the logo) and will be regenerated. `}
        {paidImages &&
          `Gemini makes each picture from the prepaid credits: about ₹4–6 each, so roughly ₹${toImage.length * 4}–${toImage.length * 6} for these. `}
        Each image takes 30 to 60 seconds, so this takes about{" "}
        {Math.max(1, Math.round(toImage.length * 0.75))} minute
        {Math.round(toImage.length * 0.75) > 1 ? "s" : ""}. Keep this page open until it finishes;
        then send the articles again to update WordPress.
      </Dialog>
      <Dialog
        open={confirming}
        onClose={() => setConfirming(false)}
        title={`Send ${toSend.length} approved article${toSend.length === 1 ? "" : "s"} to WordPress?`}
        actions={
          <>
            <Button variant="outline" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button onClick={() => void sendAll()}>
              <Send aria-hidden />
              Send {toSend.length}
            </Button>
          </>
        }
      >
        Each approved article that is not in WordPress yet, or changed since it was sent, becomes or
        updates its WordPress post.
        {wordpress === "browser" &&
          " This browser sends them, so stay on the company VPN and keep this page open until it finishes."}
      </Dialog>
    </section>
  );
}
