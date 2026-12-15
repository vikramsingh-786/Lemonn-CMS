// Fix with AI's fast path: only the sentences the failing checks point at are rewritten.
import { describe, expect, it } from "vitest";
import { applySentenceFixes, sentenceAround, sentencesToFix } from "@/features/articles/fix-spans";
import type { ArticleFields } from "@/features/articles/types";
import type { DraftCheck } from "@/features/research/types";

const fields: ArticleFields = {
  headline: "TVS Motor Q2 profit rises 52%",
  summary: "TVS Motor's profit rose. It was a record quarter.",
  body: [
    "## What happened",
    "",
    "TVS Motor reported a profit of Rs 1,377 crore. Sales hit a record high. Investors should buy now.",
    "",
    "## Key takeaways",
    "",
    "- Profit rose to a record Rs 1,377 crore.",
    "- Revenue grew.",
  ].join("\n"),
  seoTitle: "TVS Motor Q2 profit rises 52%",
  seoDescription: "TVS Motor's profit rose 52%.",
  category: "Results",
  tags: ["TVS Motor"],
};
const failed = (check: DraftCheck["check"], items: string[]): DraftCheck => ({
  check,
  passed: false,
  note: "",
  items,
});

describe("sentenceAround", () => {
  it("finds the sentence within its line, after a list marker", () => {
    const body = fields.body;
    const at = body.indexOf("record high");
    const [s, e] = sentenceAround(body, at, at + 6);
    expect(body.slice(s, e)).toBe("Sales hit a record high.");
    const bullet = body.indexOf("a record Rs");
    const [bs, be] = sentenceAround(body, bullet + 2, bullet + 8);
    expect(body.slice(bs, be)).toBe("Profit rose to a record Rs 1,377 crore.");
  });

  it("doesn't cut at a decimal point or a figure's comma", () => {
    const text = "Revenue was Rs 2,574.5 crore in Q2. Costs fell.";
    const [s, e] = sentenceAround(text, 0, 7);
    expect(text.slice(s, e)).toBe("Revenue was Rs 2,574.5 crore in Q2.");
  });
});

describe("sentencesToFix", () => {
  it("gives each sentence once, with every problem in it", () => {
    const spans = sentencesToFix(
      [failed("no_hype", ["record"]), failed("no_advice", ["should buy"])],
      fields,
    )!;
    expect(spans.map((s) => [s.field, s.text, s.problems])).toEqual([
      ["summary", "It was a record quarter.", ['no_hype: "record"']],
      ["body", "Sales hit a record high.", ['no_hype: "record"']],
      ["body", "Profit rose to a record Rs 1,377 crore.", ['no_hype: "record"']],
      ["body", "Investors should buy now.", ['no_advice: "should buy"']],
    ]);
    expect(spans.map((s) => s.id)).toEqual(["S1", "S2", "S3", "S4"]);
  });

  it("leaves the whole article to the AI for a lengths problem or one not found", () => {
    expect(sentencesToFix([failed("lengths", [])], fields)).toBeNull();
    expect(sentencesToFix([failed("no_hype", ["stellar"])], fields)).toBeNull();
  });
});

describe("applySentenceFixes", () => {
  it("replaces each sentence, removes an empty one, and keeps the layout", () => {
    const spans = sentencesToFix(
      [failed("no_hype", ["record"]), failed("no_advice", ["should buy"])],
      fields,
    )!;
    const out = applySentenceFixes(fields, spans, [
      { id: "S1", text: "It was a strong quarter." },
      { id: "S2", text: "Sales rose." },
      { id: "S3", text: "Profit rose to Rs 1,377\ncrore." },
      { id: "S4", text: "" },
    ]);
    expect(out.summary).toBe("TVS Motor's profit rose. It was a strong quarter.");
    expect(out.body).toContain(
      "TVS Motor reported a profit of Rs 1,377 crore. Sales rose.\n\n## Key takeaways",
    );
    expect(out.body).toContain("- Profit rose to Rs 1,377 crore.\n- Revenue grew.");
    expect(out.headline).toBe(fields.headline);
  });

  it("keeps a sentence the AI didn't return", () => {
    const spans = sentencesToFix([failed("no_advice", ["should buy"])], fields)!;
    expect(applySentenceFixes(fields, spans, [])).toEqual(fields);
  });
});

describe("never empties a paragraph", () => {
  it("keeps a sentence that is its paragraph's only text, even when the fix removes it", () => {
    const f = {
      ...fields,
      body: "## Background\n\nNBFCs lend money.\n\n## FAQs\n\n### What is an NBFC?\n\nA lender. It is regulated.",
    };
    const spans = sentencesToFix(
      [failed("traceable", ["NBFCs lend money.", "It is regulated."])],
      f,
    )!;
    const out = applySentenceFixes(
      f,
      spans,
      spans.map((s) => ({ id: s.id, text: "" })),
    );
    expect(out.body).toBe(
      "## Background\n\nNBFCs lend money.\n\n## FAQs\n\n### What is an NBFC?\n\nA lender.",
    );
  });
});
