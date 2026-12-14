"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

/** One run's pages, each with one job; Drafts is on Articles, where drafts are reviewed. */
export function RunTabs({ runId }: { runId: string }) {
  const pathname = usePathname();
  const tabs = [
    { href: `/runs/${runId}`, label: "Overview" },
    { href: `/articles/runs/${runId}`, label: "Drafts" },
    { href: `/runs/${runId}/stories`, label: "Stories" },
    { href: `/runs/${runId}/verification`, label: "Verification" },
    { href: `/runs/${runId}/off-topic`, label: "Off-topic" },
  ];
  return (
    <nav aria-label="Run" className="flex flex-wrap gap-2">
      {tabs.map((t) => (
        <Link
          key={t.href}
          href={t.href}
          aria-current={pathname === t.href ? "page" : undefined}
          className={cn(
            "rounded-full px-4 py-1.5 text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
            pathname === t.href
              ? "pill-raised bg-card text-foreground"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
