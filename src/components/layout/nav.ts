import {
  ChartColumn,
  FileText,
  LayoutDashboard,
  ListChecks,
  Settings,
  type LucideIcon,
} from "lucide-react";
import { can, type Permission, type Role } from "@/lib/roles";

export type NavItem = { label: string; href: string; icon: LucideIcon; requires?: Permission };

/**
 * The main nav in the header: daily work first (research happens on the Dashboard, so it has no
 * tab of its own), then what admins look at (Usage) and change (Settings: sources, users, schedule).
 */
export const NAV_ITEMS: NavItem[] = [
  { label: "Dashboard", href: "/", icon: LayoutDashboard },
  { label: "Articles", href: "/articles", icon: FileText },
  { label: "Runs", href: "/runs", icon: ListChecks, requires: "research:run" },
  { label: "Usage", href: "/usage", icon: ChartColumn, requires: "runs:manage" },
  { label: "Settings", href: "/settings/sources", icon: Settings, requires: "sources:manage" },
];

/** The nav links a role sees (read-only accounts have no runs to manage). */
export function navHrefsFor(role: Role | null): string[] {
  return NAV_ITEMS.filter((i) => !i.requires || (role !== null && can(role, i.requires))).map(
    (i) => i.href,
  );
}

/**
 * The nav item for the page at `pathname` (a run's research details count as the Dashboard; every
 * settings page counts as Settings).
 */
export function isCurrent(href: string, pathname: string): boolean {
  if (href === "/") return pathname === "/" || pathname.startsWith("/research/");
  if (href === "/settings/sources")
    return pathname === "/settings" || pathname.startsWith("/settings/");
  return pathname === href || pathname.startsWith(`${href}/`);
}
