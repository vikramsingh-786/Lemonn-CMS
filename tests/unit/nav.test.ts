// Main nav: which tabs each role sees, and which one is marked as the current page.
import { describe, expect, it } from "vitest";
import { isCurrent, navHrefsFor } from "@/components/layout/nav";

describe("navHrefsFor", () => {
  it("shows Runs only to roles that run research, and Sources and Admin only to admins", () => {
    expect(navHrefsFor("user")).toEqual(["/", "/articles"]);
    expect(navHrefsFor("team")).toEqual(["/", "/articles", "/runs"]);
    expect(navHrefsFor("admin")).toEqual([
      "/",
      "/articles",
      "/runs",
      "/admin/sources",
      "/admin/users",
    ]);
    expect(navHrefsFor(null)).toEqual(["/", "/articles"]);
  });
});

describe("isCurrent", () => {
  it("marks the Dashboard for run details, Sources for its page, and Admin for the other admin pages", () => {
    expect(isCurrent("/", "/research/abc")).toBe(true);
    expect(isCurrent("/admin/sources", "/admin/sources")).toBe(true);
    expect(isCurrent("/admin/users", "/admin/sources")).toBe(false);
    expect(isCurrent("/admin/users", "/admin/runs")).toBe(true);
    expect(isCurrent("/runs", "/runs")).toBe(true);
    expect(isCurrent("/articles", "/articles/1")).toBe(true);
    expect(isCurrent("/", "/articles")).toBe(false);
  });
});
