// The news test pages: FAQs split out for the accordion, reading time and "8 hours ago".
import { describe, expect, it } from "vitest";
import { readMinutes, splitFaqs, timeAgo } from "@/features/articles/news-format";

describe("splitFaqs", () => {
  it("takes the FAQ questions and answers out of the body, keeping the rest", () => {
    const body = [
      "The story.",
      "",
      "## Key takeaways",
      "",
      "- One fact.",
      "",
      "## FAQs",
      "",
      "### What happened?",
      "",
      "The board approved it.",
      "",
      "### When?",
      "",
      "On **Monday**.",
      "",
      "## After",
      "",
      "Tail.",
    ].join("\n");
    const { main, faqs } = splitFaqs(body);
    expect(faqs).toEqual([
      { question: "What happened?", answer: "The board approved it." },
      { question: "When?", answer: "On **Monday**." },
    ]);
    expect(main).toContain("## Key takeaways");
    expect(main).toContain("Tail.");
    expect(main).not.toContain("FAQs");
  });

  it("leaves a body without FAQs whole", () => {
    expect(splitFaqs("Only a story.")).toEqual({ main: "Only a story.", faqs: [] });
  });
});

describe("readMinutes and timeAgo", () => {
  it("rounds reading time up at 200 words a minute", () => {
    expect(readMinutes("word")).toBe(1);
    expect(readMinutes("word ".repeat(401))).toBe(3);
  });

  it("says how long ago like the website", () => {
    const now = Date.parse("2026-12-10T12:00:00Z");
    expect(timeAgo("2026-12-10T11:59:40Z", now)).toBe("just now");
    expect(timeAgo("2026-12-10T11:55:00Z", now)).toBe("5 minutes ago");
    expect(timeAgo("2026-12-10T04:00:00Z", now)).toBe("8 hours ago");
    expect(timeAgo("2026-12-09T11:00:00Z", now)).toBe("1 day ago");
    expect(timeAgo("2026-12-07T12:00:00Z", now)).toBe("3 days ago");
  });
});
