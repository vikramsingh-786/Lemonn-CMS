import Link from "next/link";
import { ArrowRight, ChartColumn, FileText, ListChecks, Settings } from "lucide-react";
import { can, type SessionUser } from "@/lib/roles";

/** Home's map of the app: where each kind of work lives, in one line each. */
export function QuickLinks({ user }: { user: SessionUser }) {
  const links = [
    {
      href: "/articles",
      icon: FileText,
      label: "Articles",
      text: "Every article, and each research run's drafts",
      show: true,
    },
    {
      href: "/runs",
      icon: ListChecks,
      label: "Runs",
      text: "Every research run: its stories and verification",
      show: can(user.role, "research:run"),
    },
    {
      href: "/usage",
      icon: ChartColumn,
      label: "Usage",
      text: "Paid API calls and what they cost",
      show: can(user.role, "runs:manage"),
    },
    {
      href: "/settings/sources",
      icon: Settings,
      label: "Settings",
      text: "Sources, users and the research schedule",
      show: can(user.role, "sources:manage"),
    },
  ].filter((l) => l.show);
  return (
    <section aria-labelledby="quick-links">
      <h2 id="quick-links" className="text-sm font-semibold">
        Where to find things
      </h2>
      <ul className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {links.map(({ href, icon: Icon, label, text }) => (
          <li key={href}>
            <Link
              href={href}
              className="surface-raised group flex h-full items-start gap-3 rounded-lg border border-border bg-card p-4 transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <span className="pill-raised grid size-9 shrink-0 place-items-center rounded-full bg-muted">
                <Icon aria-hidden className="size-4" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1 font-medium">
                  {label}
                  <ArrowRight
                    aria-hidden
                    className="size-3.5 transition-transform group-hover:translate-x-0.5"
                  />
                </span>
                <span className="mt-0.5 block text-xs text-muted-foreground">{text}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
