// Every article's body in the one format lemonn-website renders (the M&M Financial article of
// 15 Dec 2026 is the model).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BODY_SECTIONS,
  bodyHoles,
  bodyFormatProblems,
  normalizeBody,
  sectionOf,
} from "@/features/research/body-format";
import { faqCount, takeawayCount } from "@/features/research/draft-limits";

const model = readFileSync(
  new URL("./fixtures/article-format.txt", import.meta.url),
  "utf8",
).trim();

describe("the model article", () => {
  it("is already in the format: unchanged, no problems", () => {
    expect(normalizeBody(model)).toBe(model);
    expect(bodyFormatProblems(model)).toEqual([]);
    expect(takeawayCount(model)).toBe(5);
    expect(faqCount(model)).toBe(5);
  });
});

describe("normalizeBody", () => {
  const messy = [
    "**Intro** line one.",
    "Intro line two.",
    "# Important Details:",
    "1. Size: Rs 2,283 crore.",
    "2) Coupon: **8.72%**.",
    "### What Happened",
    "The committee met.",
    "**Why does this matter?**",
    "It may help.",
    "## Impact on investors and markets",
    "Risks remain.",
    "## Background and context",
    "It is an NBFC.",
    "## What next",
    "Listing follows.",
    "## Key Takeaways",
    "* One.",
    "* Two.",
    "## Frequently Asked Questions",
    "### What is an NCD?",
    "A debt instrument.",
    "Q2: What is a green shoe?",
    "A: Extra subscription.",
    "**Can retail investors apply?**",
    "Not directly.",
  ].join("\n");

  it("puts every section under its own heading, in order, with blank lines and plain bullets", () => {
    expect(normalizeBody(messy)).toBe(
      [
        "Intro line one. Intro line two.",
        "## What happened",
        "The committee met.",
        "## Key details",
        "- Size: Rs 2,283 crore.\n- Coupon: 8.72%.",
        "## Background",
        "It is an NBFC.",
        "## Why it matters",
        "It may help.",
        "## What it means for investors",
        "Risks remain.",
        "## What's next",
        "Listing follows.",
        "## Key takeaways",
        "- One.\n- Two.",
        "## FAQs",
        "### What is an NCD?",
        "A debt instrument.",
        "### What is a green shoe?",
        "Extra subscription.",
        "### Can retail investors apply?",
        "Not directly.",
      ].join("\n\n"),
    );
  });

  it("is idempotent, and the result has no format problems", () => {
    const once = normalizeBody(messy);
    expect(normalizeBody(once)).toBe(once);
    expect(bodyFormatProblems(once)).toEqual([]);
  });

  it("keeps a question that sounds like a section as an FAQ", () => {
    expect(normalizeBody("Intro.\n\n## FAQs\n\n### What's next?\n\nA listing.")).toBe(
      "Intro.\n\n## FAQs\n\n### What's next?\n\nA listing.",
    );
  });

  it("turns an unknown heading outside the FAQs into text", () => {
    expect(normalizeBody("Intro.\n\n## What happened\n\n### The deal\n\nIt closed.")).toBe(
      "Intro.\n\n## What happened\n\nThe deal\n\nIt closed.",
    );
  });
});

describe("bodyFormatProblems", () => {
  it("names missing, unknown and out-of-order sections, and a missing introduction", () => {
    expect(
      bodyFormatProblems(
        "## Why it matters\n\nX.\n\n## What happened\n\nY.\n\n## Market reaction\n\nZ.",
      ),
    ).toEqual([
      "no introduction before the first section",
      `missing sections: ${BODY_SECTIONS.filter((s) => s !== "Why it matters" && s !== "What happened").join(", ")}`,
      "other sections: Market reaction",
      "sections out of order",
    ]);
  });
});

describe("sectionOf", () => {
  it("knows each section by its other names", () => {
    expect(sectionOf("**What’s Next:**")).toBe("What's next");
    expect(sectionOf("Impact on Investors")).toBe("What it means for investors");
    expect(sectionOf("FAQ")).toBe("FAQs");
    expect(sectionOf("Market reaction")).toBeNull();
  });
});

describe("empty sections and unanswered FAQs", () => {
  it("names a heading with nothing under it and FAQ questions without answers", () => {
    const body = model
      .replace(
        /## Background\n\n[\s\S]*?\n\n## Why it matters/,
        "## Background\n\n## Why it matters",
      )
      .replace(/(### What is a green shoe option\?)\n\n[^\n]+/, "$1")
      .replace(/(### What is the BSE Bond-EBP platform\?)\n\n[^\n]+/, "$1");
    expect(bodyFormatProblems(body)).toEqual([
      "empty sections: Background",
      "2 FAQ questions without an answer",
    ]);
  });
});

describe("bodyHoles", () => {
  it("is empty for the model and names what a reader would see missing", () => {
    expect(bodyHoles(model)).toEqual([]);
    const holed = model
      .replace(
        /## What's next\n\n[\s\S]*?\n\n## Key takeaways/,
        "## What's next\n\n## Key takeaways",
      )
      .replace(/## Background\n\n[\s\S]*?\n\n(## Why it matters)/, "$1")
      .replace(/(### What is a green shoe option\?)\n\n[^\n]+/, "$1");
    expect(bodyHoles(holed)).toEqual([
      "missing sections: Background",
      "empty sections: What's next",
      "1 FAQ question without an answer",
    ]);
  });

  it("leaves out what the format fixer repairs by itself (order)", () => {
    const swapped = model
      .replace("## Why it matters", "## TEMP")
      .replace("## Background", "## Why it matters")
      .replace("## TEMP", "## Background");
    expect(bodyFormatProblems(swapped)).toContain("sections out of order");
    expect(bodyHoles(swapped)).toEqual([]);
  });
});
