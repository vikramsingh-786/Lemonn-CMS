// /articles?view= (read on the server) and Home's article ages.
import { describe, expect, it } from "vitest";
import { ageOf } from "@/features/dashboard/article-queue";
import { isListFilter } from "@/features/articles/list-view";

describe("isListFilter", () => {
  it("accepts the /articles views and nothing else", () => {
    for (const v of ["all", "draft", "to_send", "sent", "rejected"])
      expect(isListFilter(v)).toBe(true);
    expect(isListFilter("ready")).toBe(false);
    expect(isListFilter("")).toBe(false);
  });
});

describe("ageOf", () => {
  const now = Date.parse("2026-12-14T12:00:00Z");
  it("says how long ago, and marks a day or more as stale", () => {
    expect(ageOf("2026-12-14T11:30:00Z", now)).toEqual({
      label: "under an hour ago",
      stale: false,
    });
    expect(ageOf("2026-12-14T07:00:00Z", now)).toEqual({ label: "5 h ago", stale: false });
    expect(ageOf("2026-12-13T12:00:00Z", now)).toEqual({ label: "1 day ago", stale: true });
    expect(ageOf("2026-12-10T12:00:00Z", now)).toEqual({ label: "4 days ago", stale: true });
  });
});
