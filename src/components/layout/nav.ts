import { FileText, LayoutDashboard, ListChecks, type LucideIcon } from "lucide-react";

export type NavItem = { label: string; href: string; icon: LucideIcon };

/** The main nav in the header. Research happens on the Dashboard, so it has no tab of its own. */
export const NAV_ITEMS: NavItem[] = [
  { label: "Dashboard", href: "/", icon: LayoutDashboard },
  { label: "Articles", href: "/articles", icon: FileText },
  { label: "Runs", href: "/runs", icon: ListChecks },
];

/** The nav item for the page at `pathname` (a run's research details count as the Dashboard). */
export function isCurrent(href: string, pathname: string): boolean {
  if (href === "/") return pathname === "/" || pathname.startsWith("/research/");
  return pathname === href || pathname.startsWith(`${href}/`);
}
