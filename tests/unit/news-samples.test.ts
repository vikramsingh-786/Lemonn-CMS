// Filler stories on the news test pages: well-formed and unique.
import { describe, expect, it } from "vitest";
import { faqCount } from "@/features/research/draft-limits";
import { SAMPLE_STORIES, findSample, sampleAt } from "@/features/articles/news-samples";
import { splitFaqs } from "@/features/articles/news-format";

describe("sample stories", () => {
  it("have unique slugs that look like the site's", () => {
    const slugs = SAMPLE_STORIES.map((s) => s.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const slug of slugs) expect(slug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  });

  it("each read like a real draft: Key takeaways and at least 5 FAQs", () => {
    for (const s of SAMPLE_STORIES) {
      expect(s.body).toContain("## Key takeaways");
      expect(faqCount(s.body)).toBeGreaterThanOrEqual(5);
      expect(splitFaqs(s.body).faqs.every((f) => f.answer.length > 0)).toBe(true);
    }
  });

  it("are found by slug and dated relative to now", () => {
    const s = SAMPLE_STORIES[0]!;
    expect(findSample(s.slug)).toBe(s);
    expect(findSample("not-a-sample")).toBeNull();
    const now = Date.parse("2026-12-10T12:00:00Z");
    expect(Date.parse(sampleAt(s, now))).toBe(now - s.hoursAgo * 3_600_000);
  });
});
