"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  Bold,
  ChevronDown,
  ChevronUp,
  LocateFixed,
  PencilLine,
  ExternalLink,
  Eye,
  EyeOff,
  CircleCheck,
  CircleDashed,
  CircleX,
  Heading2,
  Heading3,
  ImageIcon,
  Italic,
  List,
  ListOrdered,
  Quote,
  Send,
  Sparkles,
  TriangleAlert,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatIst } from "@/features/dashboard/format";
import { SourceLink } from "@/features/dashboard/status";
import { DRAFT_LIMITS, faqCount, takeawayCount } from "@/features/research/draft-limits";
import type { ClaimStatus, DraftCheck } from "@/features/research/types";
import { cn } from "@/lib/utils";
import { prefixLines, wrapSelection, type Edit } from "./editing";
import { locateIssue, type IssueField, type IssueSpot } from "./locate";
import { ArticleBody } from "./markdown";
import { saveWordPressLogin, type WordPressLogin } from "./wordpress-login";
import { sendArticle } from "./wordpress-send";
import {
  ALLOWABLE_CHECKS,
  BLOCKING_CHECKS,
  STATUS_LABEL,
  type Article,
  type ArticleContext,
  type ArticleEvent,
  type ArticleFields,
  type ArticleFixResponse,
  type ArticleSaveRequest,
  type ArticleStatus,
} from "./types";

const CHECK_LABEL: Record<DraftCheck["check"], string> = {
  figures: "Every number is in the evidence",
  claim_ids: "Claim ids valid",
  no_copying: "No copied sentences",
  no_advice: "No investment advice",
  no_hype: "No superlatives the evidence doesn't use",
  traceable: "Every sentence traces to the evidence",
  attributed: "Partly verified figures are attributed",
  lengths: "Field lengths",
};

const CLAIM_LABEL: Record<ClaimStatus, string> = {
  verified: "Verified",
  partially_verified: "Partially verified",
  conflicting_evidence: "Conflicting evidence",
  unverified: "Not verified",
  verification_failed: "Check failed",
};

const FIELD =
  "w-full rounded-xl border border-input bg-card px-3 py-2 text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

/** Toolbar buttons: each a pure edit of the body text and selection (see editing.ts). */
const TOOLS: {
  label: string;
  icon: typeof Bold;
  edit: (v: string, s: number, e: number) => Edit;
}[] = [
  { label: "Heading", icon: Heading2, edit: (v, s, e) => prefixLines(v, s, e, "## ") },
  { label: "Subheading", icon: Heading3, edit: (v, s, e) => prefixLines(v, s, e, "### ") },
  { label: "Bold", icon: Bold, edit: (v, s, e) => wrapSelection(v, s, e, "**", "bold text") },
  { label: "Italic", icon: Italic, edit: (v, s, e) => wrapSelection(v, s, e, "*", "italic text") },
  { label: "Bullet list", icon: List, edit: (v, s, e) => prefixLines(v, s, e, "- ") },
  { label: "Numbered list", icon: ListOrdered, edit: (v, s, e) => prefixLines(v, s, e, "1. ") },
  { label: "Quote", icon: Quote, edit: (v, s, e) => prefixLines(v, s, e, "> ") },
];

const fieldsOf = (a: ArticleFields): ArticleFields => ({
  headline: a.headline,
  summary: a.summary,
  body: a.body,
  seoTitle: a.seoTitle,
  seoDescription: a.seoDescription,
  category: a.category,
  tags: a.tags,
});

const wordCount = (s: string) => (s.match(/[\p{L}\p{N}]+/gu) ?? []).length;
const sentenceCount = (s: string) =>
  s.split(/(?<=[.!?])\s+(?=[A-Z"'“‘])/).filter((x) => x.trim()).length;
/** The editor's element for each field a check can point at. */
const FIELD_ELEMENT: Record<IssueField, string> = {
  headline: "field-headline",
  summary: "field-summary",
  body: "field-body",
  seoTitle: "field-seo-title",
  seoDescription: "field-seo-description",
};

/**
 * Scrolls a textarea so that `at` is in view: measures the text before it in a hidden copy with the
 * same width and font (a textarea has no API for a character's position).
 */
function scrollTextareaTo(el: HTMLTextAreaElement, at: number) {
  const style = getComputedStyle(el);
  const mirror = document.createElement("div");
  for (const p of [
    "boxSizing",
    "width",
    "paddingTop",
    "paddingRight",
    "paddingBottom",
    "paddingLeft",
    "borderTopWidth",
    "borderRightWidth",
    "borderBottomWidth",
    "borderLeftWidth",
    "fontFamily",
    "fontSize",
    "fontWeight",
    "lineHeight",
    "letterSpacing",
    "tabSize",
  ] as const)
    mirror.style[p] = style[p];
  Object.assign(mirror.style, {
    position: "absolute",
    visibility: "hidden",
    whiteSpace: "pre-wrap",
    overflowWrap: "break-word",
    top: "0",
    left: "-9999px",
  });
  mirror.textContent = el.value.slice(0, at);
  const marker = document.createElement("span");
  marker.textContent = "\u200b";
  mirror.appendChild(marker);
  document.body.appendChild(mirror);
  const y = marker.offsetTop;
  mirror.remove();
  el.scrollTop = Math.max(0, y - el.clientHeight / 3);
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);

/** Full-page editor for one article: text, format, SEO, checks and the story's fact sheet. */
/** Unsaved text kept in this browser while the editor signs in again (see save()). */
const stashKey = (id: string) => `lemonn-article-unsaved:${id}`;
const noSubscribe = () => () => {};

export function ArticleEditor({
  initial,
  context,
  canEdit = true,
  canPublish = false,
  wordpress = "not_configured",
  images = false,
}: {
  initial: Article;
  context: ArticleContext;
  /** False for read-only roles: everything is shown, nothing can be changed. */
  canEdit?: boolean;
  /** Admins: may send ready articles to WordPress. */
  canPublish?: boolean;
  /** Who sends to WordPress (WORDPRESS_SEND_FROM), or not_configured. */
  wordpress?: "browser" | "server" | "not_configured";
  /** Banner images can be made (Cloudflare set up, and a Gemini key for pictures). */
  images?: boolean;
}) {
  const [saved, setSaved] = useState(initial);
  const [fields, setFields] = useState<ArticleFields>(() => fieldsOf(initial));
  const [mode, setMode] = useState<"write" | "preview">(canEdit ? "write" : "preview");
  const [saving, setSaving] = useState(false);
  const [sending, setSending] = useState(false);
  // Browser sending: the admin's WordPress login, asked for once and kept in this browser.
  const [askingLogin, setAskingLogin] = useState(false);
  const [wpUser, setWpUser] = useState("");
  const [wpPassword, setWpPassword] = useState("");
  const [rememberLogin, setRememberLogin] = useState(true);
  const [showWpPassword, setShowWpPassword] = useState(false);
  const [message, setMessage] = useState<{
    kind: "error" | "conflict" | "info";
    text: string;
  } | null>(null);
  const [confirmPartial, setConfirmPartial] = useState(false);
  const [confirmWarnings, setConfirmWarnings] = useState(false);
  // Rejecting asks for a reason first.
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  // Failing blocking checks the reviewer allows: approve without fixing (recorded in history).
  const [allowed, setAllowed] = useState<DraftCheck["check"][]>([]);
  // "Fix with AI": which check it is fixing ("all": every failing one), and the checks on the AI's
  // text while that text is still what the editor shows.
  const [fixing, setFixing] = useState<DraftCheck["check"] | "all" | null>(null);
  const [aiFix, setAiFix] = useState<{ text: string; checks: DraftCheck[] } | null>(null);
  // The failed check being shown in the article, and which of its places.
  const [issue, setIssue] = useState<{ check: DraftCheck["check"]; index: number } | null>(null);
  const body = useRef<HTMLTextAreaElement>(null);
  const router = useRouter();

  const dirty = useMemo(
    () => JSON.stringify(fields) !== JSON.stringify(fieldsOf(saved)),
    [fields, saved],
  );
  const partial = context.draft.verificationStatus !== "verified";
  // The checks shown: on the AI's fixed text while it is unchanged, else on the last save.
  const shownChecks = aiFix && aiFix.text === JSON.stringify(fields) ? aiFix.checks : saved.checks;
  const failing = shownChecks.filter((c) => !c.passed && BLOCKING_CHECKS.includes(c.check));
  const mustFix = failing.filter((c) => !allowed.includes(c.check));
  const issueCheck = issue
    ? shownChecks.find((c) => c.check === issue.check && !c.passed)
    : undefined;
  // Found in the current text, so edits since the last save move them along.
  const issueSpots = useMemo(
    () => (issueCheck ? locateIssue(issueCheck, fields) : []),
    [issueCheck, fields],
  );
  const issueIndex = issue ? Math.min(issue.index, Math.max(0, issueSpots.length - 1)) : 0;
  const anyFailing = shownChecks.some((c) => !c.passed);
  const set = <K extends keyof ArticleFields>(key: K, value: ArticleFields[K]) =>
    setFields((f) => ({ ...f, [key]: value }));

  const save = useCallback(
    async (status?: ArticleStatus) => {
      setSaving(true);
      setMessage(null);
      try {
        const request: ArticleSaveRequest = {
          ...fields,
          version: saved.version,
          ...(status && { status }),
          ...(status === "ready" && {
            confirmPartial,
            confirmWarnings,
            ...(allowed.length > 0 && { allowChecks: allowed }),
          }),
          ...(status === "rejected" && { reason: reason.trim() }),
        };
        const response = await fetch(`/api/articles/${saved.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(request),
        });
        if (response.status === 401) {
          // Session ended: keep the text in this browser, sign in, and come back to it.
          try {
            localStorage.setItem(
              stashKey(saved.id),
              JSON.stringify({ version: saved.version, fields }),
            );
          } catch {}
          router.push(`/login?expired=1&next=${encodeURIComponent(window.location.pathname)}`);
          return;
        }
        const data = (await response.json().catch(() => null)) as
          | (Article & { error?: undefined })
          | { error: { message: string }; article?: Article }
          | null;
        if (!response.ok || !data || data.error) {
          const text = data?.error?.message ?? `Save failed (${response.status}).`;
          setMessage({ kind: response.status === 409 ? "conflict" : "error", text });
          return;
        }
        setSaved(data);
        setFields(fieldsOf(data));
        if (status === "rejected") {
          setRejecting(false);
          setReason("");
        }
      } catch {
        setMessage({ kind: "error", text: "Could not reach the server. Your text is still here." });
      } finally {
        setSaving(false);
      }
    },
    [fields, saved.id, saved.version, confirmPartial, confirmWarnings, allowed, reason, router],
  );

  /** Scrolls to a place in the article and selects it (the write view, where it can be edited). */
  const goTo = useCallback((spot: IssueSpot | undefined) => {
    if (!spot) return;
    setMode("write");
    // After the write view renders (it may have been on preview).
    requestAnimationFrame(() => {
      const el = document.getElementById(FIELD_ELEMENT[spot.field]) as
        HTMLTextAreaElement | HTMLInputElement | null;
      if (!el) return;
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      el.focus({ preventScroll: true });
      el.setSelectionRange(spot.start, spot.end);
      if (el instanceof HTMLTextAreaElement) scrollTextareaTo(el, spot.start);
    });
  }, []);

  /** Shows a failed check's first place in the article, with the bar to fix it. */
  const showIssue = useCallback(
    (check: DraftCheck) => {
      setIssue({ check: check.check, index: 0 });
      goTo(locateIssue(check, fields)[0]);
    },
    [fields, goTo],
  );

  /** "Fix with AI": the AI rewrites what the failing checks point at; the editor reviews and saves. */
  const fixWithAi = useCallback(
    async (check: DraftCheck["check"] | "all") => {
      setFixing(check);
      setMessage(null);
      try {
        const response = await fetch(`/api/articles/${saved.id}/fix`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...fields, ...(check !== "all" && { checks: [check] }) }),
        });
        if (response.status === 401) {
          setMessage({
            kind: "error",
            text: "Your session ended. Save your text, then sign in again.",
          });
          return;
        }
        const data = (await response.json().catch(() => null)) as
          (ArticleFixResponse & { error?: undefined }) | { error: { message: string } } | null;
        if (!response.ok || !data || data.error) {
          setMessage({
            kind: "error",
            text: data?.error?.message ?? `Could not fix it (${response.status}). Try again.`,
          });
          return;
        }
        setFields(data.fields);
        setAiFix({ text: JSON.stringify(data.fields), checks: data.checks });
        const names = (cs: DraftCheck["check"][]) => cs.map((c) => CHECK_LABEL[c]).join(", ");
        setMessage({
          kind: data.remaining.length > 0 ? "error" : "info",
          text: [
            data.fixed.length > 0 && `Fixed by AI: ${names(data.fixed)}.`,
            data.remaining.length > 0 &&
              `Still failing: ${names(data.remaining)}. Edit it by hand${data.remaining.some((c) => ALLOWABLE_CHECKS.includes(c)) ? " or allow it" : ""}.`,
            "Read the changes, then Save.",
          ]
            .filter(Boolean)
            .join(" "),
        });
      } catch {
        setMessage({ kind: "error", text: "Could not reach the server. Your text is unchanged." });
      } finally {
        setFixing(null);
      }
    },
    [fields, saved.id],
  );

  const sendToWordPress = useCallback(
    async (login?: WordPressLogin) => {
      if (wordpress === "not_configured") return;
      setMessage(null);
      setSending(true);
      const outcome = await sendArticle(saved.id, saved.version, wordpress, login);
      setSending(false);
      switch (outcome.kind) {
        case "needs_login":
          setAskingLogin(true);
          return;
        case "dry_run":
          setMessage({
            kind: "info",
            text: "Dry run: nothing was sent. The exact request is in the browser console (F12 → Console).",
          });
          return;
        case "failed":
          setMessage({
            kind: outcome.status === 409 ? "conflict" : "error",
            text: outcome.message,
          });
          return;
        case "sent": {
          const data = outcome.article;
          setSaved(data);
          setAskingLogin(false);
          setMessage({
            kind: outcome.fieldsNote ? "error" : "info",
            text: `Sent to WordPress as ${data.wordpress?.status === "publish" ? "a published post" : `a ${data.wordpress?.status ?? "draft"} post`}.${outcome.fieldsNote ? ` ${outcome.fieldsNote}` : ""}`,
          });
        }
      }
    },
    [saved.id, saved.version, wordpress],
  );

  // Back from signing in again: text that couldn't be saved, kept in this browser (read without
  // an effect; the editor chooses to restore or discard it).
  const stashRaw = useSyncExternalStore(
    noSubscribe,
    () => {
      try {
        return localStorage.getItem(stashKey(initial.id));
      } catch {
        return null;
      }
    },
    () => null,
  );
  const [stashHandled, setStashHandled] = useState(false);
  const stash = useMemo(() => {
    try {
      return stashRaw ? (JSON.parse(stashRaw) as { version: number; fields: ArticleFields }) : null;
    } catch {
      return null;
    }
  }, [stashRaw]);
  const dropStash = () => {
    try {
      localStorage.removeItem(stashKey(initial.id));
    } catch {}
    setStashHandled(true);
  };

  /** Why Send to WordPress is off, in words (null: it can be sent). */
  const sendBlocked = !canPublish
    ? "Only admins can send articles to WordPress."
    : wordpress === "not_configured"
      ? "WordPress isn't connected yet (WORDPRESS_* settings)."
      : saved.status !== "ready"
        ? "Approve the article to send it to WordPress."
        : dirty
          ? "Save your changes before sending."
          : null;

  // ⌘S / Ctrl+S saves; leaving with unsaved changes asks first.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (!saving && canEdit) void save();
      }
    };
    const onLeave = (e: BeforeUnloadEvent) => {
      if (dirty) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("beforeunload", onLeave);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("beforeunload", onLeave);
    };
  }, [dirty, save, saving, canEdit]);

  function applyEdit(edit: (value: string, start: number, end: number) => Edit) {
    const el = body.current;
    if (!el) return;
    const next = edit(el.value, el.selectionStart, el.selectionEnd);
    set("body", next.value);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(next.selectionStart, next.selectionEnd);
    });
  }

  const words = wordCount(fields.body);
  const faqs = faqCount(fields.body);
  const takeaways = takeawayCount(fields.body);
  const L = DRAFT_LIMITS;

  return (
    <div className={cn("flex flex-col gap-5", issueCheck && "pb-28")}>
      {/* The problem being shown: where it is, and fixing it by hand or with AI. */}
      {issueCheck && canEdit && saved.status === "draft" && (
        <div
          role="region"
          aria-label="Problem in the article"
          className="surface-raised fixed inset-x-3 bottom-3 z-40 mx-auto flex max-w-3xl flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border border-border bg-card/95 px-4 py-3 text-sm backdrop-blur"
        >
          <div className="min-w-0 flex-1 basis-60">
            <p className="font-medium">
              {CHECK_LABEL[issueCheck.check]}
              {issueSpots.length > 1 && (
                <span className="ml-2 text-xs font-normal text-muted-foreground tabular-nums">
                  {issueIndex + 1} of {issueSpots.length}
                </span>
              )}
            </p>
            <p className="truncate text-xs text-muted-foreground">
              {(() => {
                const spot = issueSpots[issueIndex];
                if (!spot)
                  return "Not in the current text: it may be fixed already. Save to check again.";
                const text = fields[spot.field].slice(spot.start, spot.end).trim();
                return text && issueCheck.check !== "lengths"
                  ? `Highlighted: “${text.length > 160 ? `${text.slice(0, 160)}…` : text}”`
                  : issueCheck.note;
              })()}
            </p>
          </div>
          {issueSpots.length > 1 && (
            <div className="flex items-center gap-1">
              {[
                { label: "Previous place", icon: ChevronUp, step: -1 },
                { label: "Next place", icon: ChevronDown, step: 1 },
              ].map(({ label, icon: Icon, step }) => (
                <Button
                  key={label}
                  variant="ghost"
                  size="sm"
                  aria-label={label}
                  title={label}
                  className="px-2"
                  onClick={() => {
                    const index = (issueIndex + step + issueSpots.length) % issueSpots.length;
                    setIssue({ check: issueCheck.check, index });
                    goTo(issueSpots[index]);
                  }}
                >
                  <Icon aria-hidden />
                </Button>
              ))}
            </div>
          )}
          <Button
            variant="outline"
            size="sm"
            disabled={issueSpots.length === 0}
            title="Select the problem in the article to edit it yourself"
            onClick={() => goTo(issueSpots[issueIndex])}
          >
            <PencilLine aria-hidden />
            Fix manually
          </Button>
          <Button
            size="sm"
            onClick={() => void fixWithAi(issueCheck.check)}
            disabled={fixing !== null || saving}
          >
            <Sparkles aria-hidden />
            {fixing === issueCheck.check ? "Fixing…" : "Fix with AI"}
          </Button>
          <button
            type="button"
            aria-label="Close"
            onClick={() => setIssue(null)}
            className="rounded p-1 text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <X aria-hidden className="size-4" />
          </button>
        </div>
      )}
      {/* Action bar: stays in view while scrolling (from tablet width; on phones it would eat the screen). */}
      <div className="surface-raised z-30 flex md:sticky md:top-20 flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl border border-border bg-card/95 px-4 py-3 backdrop-blur">
        <Link
          href="/articles"
          className="inline-flex items-center gap-1.5 rounded text-sm text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <ArrowLeft aria-hidden className="size-4" />
          Articles
        </Link>
        <StatusBadge status={saved.status} />
        <span aria-live="polite" className="text-xs text-muted-foreground">
          {saving
            ? "Saving…"
            : dirty
              ? "Unsaved changes"
              : `Saved ${formatIst(saved.updatedAt)}${saved.updatedByName ? ` by ${saved.updatedByName}` : ""}`}
        </span>
        {!canEdit && <Badge variant="neutral">Read-only</Badge>}
        {saved.wordpress && (
          <a
            href={saved.wordpress.link}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            WordPress · {saved.wordpress.status}
            <ExternalLink aria-hidden className="size-3" />
          </a>
        )}
        <div className={cn("ml-auto flex flex-wrap items-center gap-2", !canEdit && "hidden")}>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void save()}
            disabled={saving || !dirty}
          >
            Save
            <kbd className="hidden text-[10px] text-muted-foreground sm:inline">⌘S</kbd>
          </Button>
          {saved.status === "ready" ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => void save("draft")}
              disabled={saving}
            >
              Back to editing
            </Button>
          ) : saved.status === "rejected" ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => void save("draft")}
              disabled={saving}
            >
              Restore
            </Button>
          ) : (
            <>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setRejecting(true)}
                disabled={saving || rejecting}
              >
                Reject
              </Button>
              <Button size="sm" onClick={() => void save("ready")} disabled={saving}>
                Approve
              </Button>
            </>
          )}
          <Button
            variant={saved.status === "ready" && canPublish ? "default" : "ghost"}
            size="sm"
            onClick={() => void sendToWordPress()}
            disabled={
              !canPublish ||
              wordpress === "not_configured" ||
              saved.status !== "ready" ||
              dirty ||
              saving ||
              sending
            }
            title={sendBlocked ?? undefined}
          >
            <Send aria-hidden />
            {sending ? "Sending…" : saved.wordpress ? "Update in WordPress" : "Send to WordPress"}
          </Button>
          {/* Said in words too: a disabled button's tooltip never shows on phones. */}
          {sendBlocked && !sending && (
            <p className="basis-full text-right text-xs text-muted-foreground">{sendBlocked}</p>
          )}
        </div>
      </div>

      {canEdit && rejecting && saved.status === "draft" && (
        <form
          className="flex flex-wrap items-center gap-2 rounded-2xl bg-muted px-4 py-3 text-sm"
          onSubmit={(e) => {
            e.preventDefault();
            void save("rejected");
          }}
        >
          <label htmlFor="reject-reason" className="font-medium">
            Why reject it?
          </label>
          <input
            id="reject-reason"
            autoFocus
            value={reason}
            maxLength={500}
            onChange={(e) => setReason(e.target.value)}
            placeholder="E.g. old news, the filing doesn't support the headline"
            className={cn(FIELD, "min-w-0 flex-1")}
          />
          <Button type="submit" size="sm" disabled={saving || reason.trim().length < 3}>
            Reject article
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setRejecting(false);
              setReason("");
            }}
          >
            Cancel
          </Button>
        </form>
      )}

      {canPublish && askingLogin && wordpress === "browser" && (
        <form
          className="flex flex-col gap-2 rounded-2xl bg-muted px-4 py-3 text-sm"
          onSubmit={(e) => {
            e.preventDefault();
            const login = { username: wpUser.trim(), appPassword: wpPassword.replace(/\s+/g, "") };
            if (rememberLogin) saveWordPressLogin(login);
            setWpPassword("");
            setShowWpPassword(false);
            void sendToWordPress(login);
          }}
        >
          <p className="text-xs text-muted-foreground">
            This browser sends the post to WordPress, so be on the company VPN. Use your WordPress
            username and an Application Password (wp-admin → Users → Profile → Application
            Passwords). It is kept only in this browser, never on the server.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="wp-user" className="font-medium">
              WordPress username
            </label>
            <input
              id="wp-user"
              autoFocus
              autoComplete="username"
              value={wpUser}
              maxLength={100}
              onChange={(e) => setWpUser(e.target.value)}
              className={cn(FIELD, "w-40")}
            />
            <label htmlFor="wp-password" className="font-medium">
              Application password
            </label>
            <div className="relative min-w-0 flex-1">
              <input
                id="wp-password"
                type={showWpPassword ? "text" : "password"}
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                value={wpPassword}
                maxLength={100}
                onChange={(e) => setWpPassword(e.target.value)}
                className={cn(FIELD, "w-full pr-10")}
              />
              <button
                type="button"
                onClick={() => setShowWpPassword((v) => !v)}
                aria-label={showWpPassword ? "Hide password" : "Show password"}
                aria-pressed={showWpPassword}
                aria-controls="wp-password"
                title={showWpPassword ? "Hide password" : "Show password"}
                className="absolute inset-y-0 right-0 grid w-10 place-items-center rounded-r-md text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                {showWpPassword ? (
                  <EyeOff aria-hidden className="size-4" />
                ) : (
                  <Eye aria-hidden className="size-4" />
                )}
              </button>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={rememberLogin}
                onChange={(e) => setRememberLogin(e.target.checked)}
              />
              Remember in this browser
            </label>
            <Button
              type="submit"
              size="sm"
              className="ml-auto"
              disabled={sending || !wpUser.trim() || wpPassword.replace(/\s+/g, "").length < 16}
            >
              <Send aria-hidden />
              Send to WordPress
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setAskingLogin(false)}>
              Cancel
            </Button>
          </div>
        </form>
      )}

      {canEdit && stash && !stashHandled && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-3 rounded-2xl bg-muted px-4 py-3 text-sm"
        >
          <span className="min-w-0 flex-1">
            {stash.version === saved.version
              ? "You have unsaved changes from before you signed in again."
              : "You have unsaved changes from before you signed in again, but the article has been saved since. Restoring replaces that newer text."}
          </span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setFields(stash.fields);
              dropStash();
            }}
          >
            Restore
          </Button>
          <Button variant="ghost" size="sm" onClick={dropStash}>
            Discard
          </Button>
        </div>
      )}

      {message && (
        <div
          role={message.kind === "info" ? "status" : "alert"}
          className={cn(
            "flex flex-wrap items-center gap-3 rounded-2xl px-4 py-3 text-sm",
            message.kind === "info" ? "bg-muted text-foreground" : "bg-warning-soft text-warning",
          )}
        >
          <TriangleAlert aria-hidden className="size-4 shrink-0" />
          <span className="min-w-0 flex-1">{message.text}</span>
          {message.kind === "conflict" && (
            <Button variant="outline" size="sm" onClick={() => window.location.reload()}>
              Reload
            </Button>
          )}
        </div>
      )}

      {/* Read-only roles: every field and button inside is disabled by the fieldset. */}
      <fieldset disabled={!canEdit} className="m-0 min-w-0 border-0 p-0">
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start">
          {/* Writing column */}
          <section
            aria-label="Article"
            className="surface-raised flex min-w-0 flex-col gap-5 rounded-lg border border-border bg-card p-4 sm:p-6"
          >
            <Field
              label="Headline"
              count={`${fields.headline.length} / ${L.headline}`}
              over={fields.headline.length > L.headline}
            >
              {(id) => (
                <textarea
                  id={id}
                  rows={2}
                  value={fields.headline}
                  onChange={(e) => set("headline", e.target.value.replace(/\n/g, " "))}
                  className={cn(
                    FIELD,
                    "resize-none font-display text-xl font-semibold tracking-tight sm:text-2xl",
                  )}
                />
              )}
            </Field>

            <Field
              label="Summary"
              hint="The standfirst under the headline"
              count={`${sentenceCount(fields.summary)} / ${L.summarySentencesMax} sentences`}
              over={sentenceCount(fields.summary) > L.summarySentencesMax}
            >
              {(id) => (
                <textarea
                  id={id}
                  rows={3}
                  value={fields.summary}
                  onChange={(e) => set("summary", e.target.value)}
                  className={cn(FIELD, "resize-y")}
                />
              )}
            </Field>

            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-medium">Body</span>
                <span className="text-xs tabular-nums">
                  <span
                    className={
                      words < L.bodyWordsMin || words > L.bodyWordsMax
                        ? "text-warning"
                        : "text-muted-foreground"
                    }
                  >
                    {words} words · aim for {L.bodyWordsMin}–{L.bodyWordsMax}
                  </span>
                  <span className="text-muted-foreground"> · </span>
                  <span className={faqs !== L.faqs ? "text-warning" : "text-muted-foreground"}>
                    {faqs}/{L.faqs} FAQs
                  </span>
                  <span className="text-muted-foreground"> · </span>
                  <span
                    className={takeaways !== L.takeaways ? "text-warning" : "text-muted-foreground"}
                  >
                    {takeaways}/{L.takeaways} takeaways
                  </span>
                </span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-muted p-1">
                <div role="toolbar" aria-label="Formatting" className="flex flex-wrap gap-0.5">
                  {TOOLS.map(({ label, icon: Icon, edit }) => (
                    <button
                      key={label}
                      type="button"
                      title={label}
                      aria-label={label}
                      onClick={() => applyEdit(edit)}
                      disabled={mode === "preview"}
                      className="grid size-8 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-card hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-40"
                    >
                      <Icon aria-hidden className="size-4" />
                    </button>
                  ))}
                </div>
                <div role="group" aria-label="View" className="flex gap-0.5">
                  {(["write", "preview"] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      aria-pressed={mode === m}
                      onClick={() => setMode(m)}
                      className={cn(
                        "rounded-lg px-3 py-1.5 text-xs font-medium capitalize transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                        mode === m
                          ? "bg-card text-foreground shadow-sm"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              </div>
              {mode === "write" ? (
                <>
                  <textarea
                    ref={body}
                    id="field-body"
                    aria-label="Body"
                    rows={20}
                    value={fields.body}
                    onChange={(e) => set("body", e.target.value)}
                    className={cn(FIELD, "min-h-[24rem] resize-y leading-7")}
                  />
                  <p className="text-xs text-muted-foreground">
                    Blank line between paragraphs · <code>## Heading</code> · <code>- list</code> ·{" "}
                    <code>**bold**</code> · <code>*italic*</code> · <code>&gt; quote</code>
                  </p>
                </>
              ) : (
                <article className="rounded-xl border border-border bg-background/40 p-4 sm:p-6">
                  <h1 className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">
                    {fields.headline}
                  </h1>
                  <p className="mt-3 text-base text-muted-foreground">{fields.summary}</p>
                  <ArticleBody source={fields.body} className="mt-6" />
                </article>
              )}
            </div>
          </section>

          {/* Side column: checks, SEO, category, fact sheet */}
          <aside className="flex min-w-0 flex-col gap-5">
            <Panel
              title="Checks"
              note={
                aiFix && aiFix.text === JSON.stringify(fields)
                  ? "Checks on the AI's fixed text. Save to keep it."
                  : dirty
                    ? "Showing the last save; unsaved edits are checked when you save."
                    : "Re-checked on every save."
              }
            >
              <ul className="space-y-1.5 text-sm">
                {shownChecks.map((c) => (
                  <li key={c.check} className="flex items-start gap-2">
                    {c.passed ? (
                      <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />
                    ) : BLOCKING_CHECKS.includes(c.check) ? (
                      <CircleX aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />
                    ) : (
                      <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
                    )}
                    <span className="min-w-0">
                      {!c.passed && canEdit && saved.status === "draft" ? (
                        // Click the problem to see it in the article.
                        <button
                          type="button"
                          onClick={() => showIssue(c)}
                          className={cn(
                            "block w-full rounded text-left hover:text-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                            issue?.check === c.check && "text-primary",
                          )}
                        >
                          {CHECK_LABEL[c.check]}
                          {c.note && (
                            <span className="block text-xs text-muted-foreground">{c.note}</span>
                          )}
                        </button>
                      ) : (
                        <>
                          {CHECK_LABEL[c.check]}
                          {c.note && (
                            <span className="block text-xs text-muted-foreground">{c.note}</span>
                          )}
                        </>
                      )}
                      {!c.passed && canEdit && saved.status === "draft" && (
                        <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                          <button
                            type="button"
                            onClick={() => showIssue(c)}
                            className="inline-flex items-center gap-1 rounded font-medium text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                          >
                            <LocateFixed aria-hidden className="size-3" />
                            Show in article
                          </button>
                          {ALLOWABLE_CHECKS.includes(c.check) && (
                            <label className="inline-flex items-center gap-1 text-muted-foreground">
                              <input
                                type="checkbox"
                                checked={allowed.includes(c.check)}
                                onChange={(e) =>
                                  setAllowed((a) =>
                                    e.target.checked
                                      ? [...a, c.check]
                                      : a.filter((x) => x !== c.check),
                                  )
                                }
                                className="size-3.5 accent-[var(--primary)]"
                              />
                              Allow: approve without fixing
                            </label>
                          )}
                        </span>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
              {saved.status === "draft" && (
                <div className="mt-4 border-t border-border pt-3 text-xs text-muted-foreground">
                  {mustFix.length > 0 ? (
                    <p>
                      Fix the failed checks (red) before approving: by hand, or with &ldquo;Fix with
                      AI&rdquo;.
                      {mustFix.some((c) => ALLOWABLE_CHECKS.includes(c.check)) &&
                        " If a check is wrong for this article, tick Allow to approve it anyway."}{" "}
                      Amber ones are advice.
                    </p>
                  ) : failing.length > 0 ? (
                    <p>
                      Allowed: {failing.map((c) => CHECK_LABEL[c.check]).join(", ")}. Approving
                      records that you allowed it.
                    </p>
                  ) : (
                    <p>No blocking issues. Approve it once you have read it in full.</p>
                  )}
                  {canEdit && anyFailing && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="mt-2"
                      onClick={() => void fixWithAi("all")}
                      disabled={fixing !== null || saving}
                    >
                      <Sparkles aria-hidden />
                      {fixing === "all" ? "Fixing… (up to a minute)" : "Fix all with AI"}
                    </Button>
                  )}
                  {partial && (
                    <label className="mt-2 flex items-start gap-2 text-foreground">
                      <input
                        type="checkbox"
                        checked={confirmPartial}
                        onChange={(e) => setConfirmPartial(e.target.checked)}
                        className="mt-0.5 size-4 accent-[var(--primary)]"
                      />
                      <span>I have checked the partially verified claims in the fact sheet.</span>
                    </label>
                  )}
                  {context.warnings.length > 0 && (
                    <div className="mt-2 text-foreground">
                      <p className="font-medium">Verification warnings</p>
                      <ul className="mt-1 list-disc space-y-0.5 pl-4 text-muted-foreground">
                        {context.warnings.map((w) => (
                          <li key={w}>{w}</li>
                        ))}
                      </ul>
                      <label className="mt-2 flex items-start gap-2">
                        <input
                          type="checkbox"
                          checked={confirmWarnings}
                          onChange={(e) => setConfirmWarnings(e.target.checked)}
                          className="mt-0.5 size-4 accent-[var(--primary)]"
                        />
                        <span>I have checked that the article handles these warnings.</span>
                      </label>
                    </div>
                  )}
                </div>
              )}
            </Panel>

            {(saved.image || (images && saved.status === "ready")) && (
              <BannerImage
                article={saved}
                canGenerate={images && canEdit && saved.status === "ready"}
                onGenerated={setSaved}
              />
            )}

            <Panel title="Search & SEO">
              <div className="flex flex-col gap-3">
                <Field
                  label="SEO title"
                  count={`${fields.seoTitle.length} / ${L.seoTitle}`}
                  over={fields.seoTitle.length > L.seoTitle}
                >
                  {(id) => (
                    <input
                      id={id}
                      value={fields.seoTitle}
                      onChange={(e) => set("seoTitle", e.target.value)}
                      className={FIELD}
                    />
                  )}
                </Field>
                <Field
                  label="SEO description"
                  count={`${fields.seoDescription.length} / ${L.seoDescription}`}
                  over={fields.seoDescription.length > L.seoDescription}
                >
                  {(id) => (
                    <textarea
                      id={id}
                      rows={3}
                      value={fields.seoDescription}
                      onChange={(e) => set("seoDescription", e.target.value)}
                      className={cn(FIELD, "resize-none")}
                    />
                  )}
                </Field>
                {/* How the article would look in search results. */}
                <div className="rounded-xl bg-muted p-3">
                  <p className="text-[11px] text-muted-foreground">Search preview</p>
                  <p className="mt-1 truncate text-xs text-muted-foreground">
                    lemonn.co.in › news › {slug(fields.headline)}
                  </p>
                  <p className="mt-0.5 line-clamp-2 text-base leading-snug text-[#1a0dab] dark:text-[#8ab4f8]">
                    {fields.seoTitle || fields.headline}
                  </p>
                  <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
                    {fields.seoDescription}
                  </p>
                </div>
              </div>
            </Panel>

            <Panel title="Category & tags">
              <div className="flex flex-col gap-3">
                <Field label="Category">
                  {(id) => (
                    <select
                      id={id}
                      value={fields.category}
                      onChange={(e) => set("category", e.target.value)}
                      className={FIELD}
                    >
                      {context.categories.map((c) => (
                        <option key={c}>{c}</option>
                      ))}
                    </select>
                  )}
                </Field>
                <TagInput
                  tags={fields.tags}
                  onChange={(tags) => set("tags", tags)}
                  min={L.tagsMin}
                  max={L.tagsMax}
                />
              </div>
            </Panel>

            <History events={saved.history} />

            <FactSheet context={context} />
          </aside>
        </div>
      </fieldset>
    </div>
  );
}

const EVENT_LABEL: Record<ArticleEvent["kind"], string> = {
  created: "Opened",
  saved: "Edited",
  ready: "Approved",
  rejected: "Rejected",
  restored: "Restored to editing",
  reopened: "Back to editing",
  sent: "Sent to WordPress",
  image: "Banner image",
  autopilot: "Autopilot",
};

/** Who did what and when, newest first: the approval record. */
function History({ events }: { events: readonly ArticleEvent[] }) {
  // Consecutive edits by the same person collapse into one line.
  const shown = [...events]
    .reverse()
    .filter(
      (e, i, all) =>
        !(
          e.kind === "saved" &&
          all[i - 1]?.kind === "saved" &&
          all[i - 1]?.userName === e.userName
        ),
    );
  return (
    <Panel title="History">
      {shown.length === 0 ? (
        <p className="text-xs text-muted-foreground">No history: edited before it was recorded.</p>
      ) : (
        <ol className="flex flex-col gap-2 text-sm">
          {shown.map((e) => (
            <li key={`${e.version}-${e.kind}-${e.at}`} className="min-w-0">
              <span className="font-medium">{EVENT_LABEL[e.kind]}</span>
              <span className="text-muted-foreground">
                {" "}
                by {e.userName ?? "a removed account"} · {formatIst(e.at)}
              </span>
              {e.note && <span className="block text-xs text-muted-foreground">{e.note}</span>}
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}

function StatusBadge({ status }: { status: ArticleStatus }) {
  return (
    <Badge variant={status === "ready" ? "success" : status === "rejected" ? "neutral" : "warning"}>
      {status === "ready" ? <CircleCheck aria-hidden /> : <CircleDashed aria-hidden />}
      {STATUS_LABEL[status]}
    </Badge>
  );
}

function Panel({
  title,
  note,
  children,
}: {
  title: string;
  note?: string;
  children: React.ReactNode;
}) {
  return (
    <section
      className="surface-raised rounded-lg border border-border bg-card p-4 sm:p-5"
      aria-label={title}
    >
      <h2 className="font-display text-base font-semibold tracking-tight">{title}</h2>
      {note && <p className="mt-1 text-xs text-muted-foreground">{note}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

function Field({
  label,
  hint,
  count,
  over,
  children,
}: {
  label: string;
  hint?: string;
  count?: string;
  over?: boolean;
  children: (id: string) => React.ReactNode;
}) {
  const id = `field-${slug(label)}`;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <label htmlFor={id} className="text-sm font-medium">
          {label}
          {hint && <span className="ml-2 text-xs font-normal text-muted-foreground">{hint}</span>}
        </label>
        {count && (
          <span
            className={cn("text-xs tabular-nums", over ? "text-warning" : "text-muted-foreground")}
          >
            {count}
          </span>
        )}
      </div>
      {children(id)}
    </div>
  );
}

function TagInput({
  tags,
  onChange,
  min,
  max,
}: {
  tags: string[];
  onChange: (tags: string[]) => void;
  min: number;
  max: number;
}) {
  const [draft, setDraft] = useState("");
  const add = () => {
    const tag = draft.trim().replace(/,$/, "");
    if (tag && tags.length < 10 && !tags.some((t) => t.toLowerCase() === tag.toLowerCase()))
      onChange([...tags, tag]);
    setDraft("");
  };
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between">
        <label htmlFor="field-tags" className="text-sm font-medium">
          Tags
        </label>
        <span
          className={cn(
            "text-xs tabular-nums",
            tags.length < min || tags.length > max ? "text-warning" : "text-muted-foreground",
          )}
        >
          {tags.length} · aim for {min}–{max}
        </span>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {tags.map((t) => (
          <span
            key={t}
            className="inline-flex items-center gap-1 rounded-full bg-muted py-0.5 pr-1 pl-2.5 text-xs"
          >
            {t}
            <button
              type="button"
              aria-label={`Remove tag ${t}`}
              onClick={() => onChange(tags.filter((x) => x !== t))}
              className="grid size-5 place-items-center rounded-full text-muted-foreground hover:bg-card hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <X aria-hidden className="size-3" />
            </button>
          </span>
        ))}
      </div>
      <input
        id="field-tags"
        value={draft}
        placeholder="Add a tag and press Enter"
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === ",") {
            e.preventDefault();
            add();
          }
        }}
        onBlur={add}
        className={FIELD}
      />
    </div>
  );
}

/** What the article may say: each claim's verification and evidence, and what isn't confirmed. */
function FactSheet({ context }: { context: ArticleContext }) {
  const { draft, story } = context;
  const evidence = new Map(story.evidence.map((e) => [e.id, e]));
  const claims = story.claims.filter((a) => a.materiality !== "low");
  return (
    <Panel
      title="Fact sheet"
      note="Only verified facts may be stated as fact; partially verified ones must be attributed."
    >
      <div className="flex flex-wrap gap-1.5">
        <Badge variant={draft.verificationStatus === "verified" ? "success" : "warning"}>
          {draft.verificationStatus === "verified" ? "Verified story" : "Partially verified story"}
        </Badge>
        <Badge variant="outline">AI draft · {draft.model}</Badge>
      </div>
      <ul className="mt-3 space-y-2">
        {claims.map((a) => {
          const links = a.links
            .filter((l) => l.relation === "supports")
            .map((l) => evidence.get(l.evidenceId))
            .filter((e) => e !== undefined);
          return (
            <li key={a.id} className="rounded-xl bg-muted px-3 py-2.5 text-xs">
              <span
                className={cn(
                  "font-medium",
                  a.status === "verified"
                    ? "text-success"
                    : a.status === "partially_verified"
                      ? "text-warning"
                      : "text-muted-foreground",
                )}
              >
                {CLAIM_LABEL[a.status]}
                {a.supporting && " · supporting detail"}
              </span>
              <p className="mt-0.5 text-foreground">{a.claim}</p>
              {links.map((e) => (
                <p key={e.id} className="mt-1 flex min-w-0 items-baseline gap-1.5">
                  <span
                    className={cn(
                      "shrink-0",
                      e.kind === "primary" ? "text-success" : "text-muted-foreground",
                    )}
                  >
                    {e.kind === "primary" ? "Official" : "News"}
                  </span>
                  <SourceLink href={e.url}>{e.title || e.url}</SourceLink>
                </p>
              ))}
            </li>
          );
        })}
      </ul>
      {draft.missingEvidenceWarnings.length > 0 && (
        <div className="mt-3">
          <p className="text-xs font-medium text-warning">Not confirmed: don’t state as fact</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-muted-foreground">
            {draft.missingEvidenceWarnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      )}
      <p className="mt-3 flex min-w-0 items-baseline gap-1.5 text-xs">
        <span className="shrink-0 font-medium">Original · {story.publisher}</span>
        <SourceLink href={story.url}>{story.headline}</SourceLink>
      </p>
    </Panel>
  );
}

/**
 * The banner image (featured image in WordPress): made by Cloudflare Workers AI from the headline
 * and summary. Look it over and generate again until it fits.
 */
function BannerImage({
  article,
  canGenerate,
  onGenerated,
}: {
  article: Article;
  canGenerate: boolean;
  onGenerated: (article: Article) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Writes a prompt from the story (editorial brief) and draws it: no manual prompts. */
  const generate = async () => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/articles/${article.id}/image`, { method: "POST" });
      const data = (await response.json().catch(() => null)) as
        (Article & { error?: undefined }) | { error: { message: string } } | null;
      if (!response.ok || !data || data.error)
        setError(
          data?.error?.message ??
            (response.status === 504
              ? "Generating took too long. Try again in a minute."
              : `Generating failed (${response.status}).`),
        );
      else onGenerated(data);
    } catch {
      setError("Could not reach the server.");
    } finally {
      setBusy(false);
    }
  };
  const image = article.image;
  return (
    <Panel
      title="Banner image"
      note={
        image
          ? `Generated ${formatIst(image.createdAt)}${image.wpMediaId === null ? " · not in WordPress yet" : " · in WordPress"}`
          : "An editorial image made from the story. Sent as the featured image."
      }
    >
      <div className="flex flex-col gap-3">
        {image ? (
          // eslint-disable-next-line @next/next/no-img-element -- our own API, private bytes
          <img
            src={`/api/articles/${article.id}/image?v=${encodeURIComponent(image.createdAt)}`}
            alt={article.headline}
            className={cn("h-auto w-full rounded-lg border border-border", busy && "opacity-50")}
          />
        ) : (
          <div className="flex aspect-[1200/630] w-full items-center justify-center rounded-lg border border-dashed border-border text-muted-foreground">
            <ImageIcon aria-hidden className="size-8" />
          </div>
        )}
        {error && <p className="text-xs text-destructive">{error}</p>}
        {canGenerate && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => void generate()}
            disabled={busy}
            title="Write a new image prompt from the story and draw it"
          >
            <ImageIcon aria-hidden />
            {busy ? "Generating…" : image ? "Regenerate" : "Generate image"}
          </Button>
        )}
      </div>
    </Panel>
  );
}
