// Main nav: which tabs each role sees, and which one is marked as the current page.
import { describe, expect, it } from "vitest";
import { isCurrent, navHrefsFor } from "@/components/layout/nav";

describe("navHrefsFor", () => {
  it("shows Runs only to roles that run research, and Admin only to admins", () => {
    expect(navHrefsFor("user")).toEqual(["/", "/articles", "/news"]);
    expect(navHrefsFor("team")).toEqual(["/", "/articles", "/news", "/runs"]);
    expect(navHrefsFor("admin")).toEqual(["/", "/articles", "/news", "/runs", "/admin/users"]);
    expect(navHrefsFor(null)).toEqual(["/", "/articles", "/news"]);
  });
});

describe("isCurrent", () => {
  it("marks the Dashboard for run details, and Admin for every admin page", () => {
    expect(isCurrent("/", "/research/abc")).toBe(true);
    expect(isCurrent("/admin/users", "/admin/sources")).toBe(true);
    expect(isCurrent("/runs", "/runs")).toBe(true);
    expect(isCurrent("/articles", "/articles/1")).toBe(true);
    expect(isCurrent("/", "/articles")).toBe(false);
  });
});
