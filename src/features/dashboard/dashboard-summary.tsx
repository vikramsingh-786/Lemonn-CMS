import Link from "next/link";
import {
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleSlash,
  LoaderCircle,
  PenLine,
  Send,
  SendHorizontal,
} from "lucide-react";
import type { ArticleCounts } from "@/features/articles/types";
import { RESEARCH_STATUS_LABEL, type ResearchStatus } from "./data";

type DashboardSummaryProps = {
  researchStatus: ResearchStatus;
  /** "09:05 IST Thu" when the background worker runs research on a schedule. */
  nextRun: string | null;
  /** Across every run, as of when the page loaded. */
  counts: ArticleCounts;
};

const RESEARCH_ICON = {
  idle: CircleDashed,
  running: LoaderCircle,
  done: CircleCheck,
  error: CircleAlert,
  cancelled: CircleSlash,
} as const;

const RESEARCH_DETAIL: Record<ResearchStatus, string> = {
  idle: "Searches the last 24 hours",
  running: "Discovering news (last 24h)",
  done: "Drafts are below",
  error: "See the message above",
  cancelled: "Stopped; finished steps are kept",
};

const TONE: Record<ResearchStatus, string> = {
  idle: "text-foreground",
  running: "text-primary",
  done: "text-success",
  error: "text-destructive",
  cancelled: "text-muted-foreground",
};

/**
 * The four numbers an editor acts on: where research stands, and how many articles are in editing,
 * waiting to be sent, and sent today. Each card opens the matching list.
 */
export function DashboardSummary({ researchStatus, nextRun, counts }: DashboardSummaryProps) {
  const ResearchIcon = RESEARCH_ICON[researchStatus];
  const cards = [
    {
      label: "Research",
      value: RESEARCH_STATUS_LABEL[researchStatus],
      detail:
        researchStatus !== "running" && nextRun
          ? `Next run ${nextRun}`
          : RESEARCH_DETAIL[researchStatus],
      href: "/runs",
      tone: TONE[researchStatus],
      icon: (
        <ResearchIcon
          aria-hidden
          className={researchStatus === "running" ? "animate-spin" : undefined}
        />
      ),
    },
    {
      label: "In editing",
      value: String(counts.editing),
      detail: "Opened, not approved yet",
      href: "/articles?view=draft",
      tone: "text-foreground",
      icon: <PenLine aria-hidden />,
    },
    {
      label: "Ready to send",
      value: String(counts.toSend),
      detail: "Approved, not in WordPress yet",
      href: "/articles?view=to_send",
      tone: counts.toSend > 0 ? "text-warning" : "text-foreground",
      icon: <SendHorizontal aria-hidden />,
    },
    {
      label: "Sent today",
      value: String(counts.sentToday),
      detail: "To WordPress since midnight IST",
      href: "/articles?view=sent",
      tone: counts.sentToday > 0 ? "text-success" : "text-foreground",
      icon: <Send aria-hidden />,
    },
  ];

  return (
    <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {cards.map((card) => (
        <li key={card.label}>
          <Link
            href={card.href}
            className="surface-raised flex h-full flex-col gap-2 rounded-3xl bg-card p-2.5 transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <span className="flex items-center gap-2">
              <span className="pill-raised flex-1 truncate rounded-full bg-muted px-3.5 py-1.5 text-sm text-foreground">
                {card.label}
              </span>
              <span className="pill-raised grid size-8 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground [&_svg]:size-4">
                {card.icon}
              </span>
            </span>
            <span
              className={`pill-inset rounded-full bg-background/60 px-3.5 py-1.5 font-display text-xl font-semibold tracking-tight tabular-nums ${card.tone}`}
            >
              {card.value}
            </span>
            <span className="px-3.5 pb-1 text-xs text-muted-foreground">{card.detail}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
