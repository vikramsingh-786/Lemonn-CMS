// Main nav: which tabs each role sees, and which one is marked as the current page.
import { describe, expect, it } from "vitest";
import { isCurrent, navHrefsFor } from "@/components/layout/nav";

describe("navHrefsFor", () => {
  it("shows Runs only to roles that run research, and Usage and Settings only to admins", () => {
    expect(navHrefsFor("user")).toEqual(["/", "/articles"]);
    expect(navHrefsFor("team")).toEqual(["/", "/articles", "/runs"]);
    expect(navHrefsFor("admin")).toEqual([
      "/",
      "/articles",
      "/runs",
      "/usage",
      "/settings/sources",
    ]);
    expect(navHrefsFor(null)).toEqual(["/", "/articles"]);
  });
});

describe("isCurrent", () => {
  it("marks Runs for a run's pages, and Settings for every settings page", () => {
    expect(isCurrent("/runs", "/runs/abc/stories")).toBe(true);
    expect(isCurrent("/", "/runs/abc")).toBe(false);
    expect(isCurrent("/settings/sources", "/settings/sources")).toBe(true);
    expect(isCurrent("/settings/sources", "/settings/users")).toBe(true);
    expect(isCurrent("/settings/sources", "/settings/schedule")).toBe(true);
    expect(isCurrent("/usage", "/usage")).toBe(true);
    expect(isCurrent("/runs", "/runs")).toBe(true);
    expect(isCurrent("/articles", "/articles/1")).toBe(true);
    expect(isCurrent("/articles", "/articles/runs/abc")).toBe(true);
    expect(isCurrent("/", "/articles")).toBe(false);
  });
});
