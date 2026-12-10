import {
  FileText,
  LayoutDashboard,
  ListChecks,
  Newspaper,
  Settings,
  type LucideIcon,
} from "lucide-react";
import { can, type Permission, type Role } from "@/lib/roles";

export type NavItem = { label: string; href: string; icon: LucideIcon; requires?: Permission };

/** The main nav in the header. Research happens on the Dashboard, so it has no tab of its own. */
export const NAV_ITEMS: NavItem[] = [
  { label: "Dashboard", href: "/", icon: LayoutDashboard },
  { label: "Articles", href: "/articles", icon: FileText },
  /** Test pages: how stories will look before WordPress. */
  { label: "News", href: "/news", icon: Newspaper },
  { label: "Runs", href: "/runs", icon: ListChecks, requires: "research:run" },
  { label: "Admin", href: "/admin/users", icon: Settings, requires: "users:manage" },
];

/** The nav links a role sees (read-only accounts have no runs to manage). */
export function navHrefsFor(role: Role | null): string[] {
  return NAV_ITEMS.filter((i) => !i.requires || (role !== null && can(role, i.requires))).map(
    (i) => i.href,
  );
}

/** The nav item for the page at `pathname` (a run's research details count as the Dashboard). */
export function isCurrent(href: string, pathname: string): boolean {
  if (href === "/") return pathname === "/" || pathname.startsWith("/research/");
  if (href === "/admin/users") return pathname.startsWith("/admin/");
  return pathname === href || pathname.startsWith(`${href}/`);
}
