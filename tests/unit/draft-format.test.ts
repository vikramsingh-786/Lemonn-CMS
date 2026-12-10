// The draft body's Key takeaways and FAQs: headings aren't fact sentences for the traceability
// check, bullets and answers still are.
import { describe, expect, it, vi } from "vitest";
import {
  proseForTrace,
  runDraftChecks,
  unattributedSentences,
} from "@/features/research/draft-checks";
import { faqCount } from "@/features/research/draft-limits";

vi.mock("server-only", () => ({}));

const allowed =
  "Bank of Maharashtra raised fixed deposit rates by up to 125 basis points on deposits of up to Rs 2 crore, the bank said in an exchange filing on December 5.";

const body = [
  "Bank of Maharashtra raised fixed deposit rates by up to 125 basis points, the bank said in an exchange filing.",
  "",
  "## Key takeaways",
  "",
  "- Bank of Maharashtra raised fixed deposit rates by up to 125 basis points.",
  "- The new rates apply to deposits of up to Rs 2 crore.",
  "",
  "## FAQs",
  "",
  "### Which deposits do the new fixed deposit rates cover?",
  "",
  "The bank said the new rates apply to deposits of up to Rs 2 crore.",
].join("\n");

describe("proseForTrace", () => {
  it("drops headings and bullet markers, keeps every statement", () => {
    const prose = proseForTrace(body);
    expect(prose).not.toContain("Key takeaways");
    expect(prose).not.toContain("Which deposits");
    expect(prose).toContain("\nThe new rates apply to deposits of up to Rs 2 crore.");
    expect(prose).toContain("The bank said the new rates apply");
  });
});

describe("traceability with Key takeaways and FAQs", () => {
  const draft = {
    headline: "Bank of Maharashtra raises FD rates by up to 125 bps",
    summary: "Bank of Maharashtra raised fixed deposit rates by up to 125 basis points.",
    body,
    seoTitle: "Bank of Maharashtra raises FD rates",
    seoDescription: "Bank of Maharashtra raised fixed deposit rates by up to 125 basis points.",
    tags: ["Bank of Maharashtra", "FD rates"],
    claimIdsUsed: ["K1"],
  };
  const ctx = { allowedText: allowed, givenIds: ["K1"], copySources: [] };
  const traceable = (b: string) =>
    runDraftChecks({ ...draft, body: b }, ctx).find((c) => c.check === "traceable")!;

  it("passes when the takeaways and answers come from the evidence", () => {
    expect(traceable(body).passed).toBe(true);
  });

  it("still flags an FAQ answer or a takeaway the evidence doesn't support", () => {
    const answer = `${body}\n\nAnalysts widely expect other public sector lenders to follow quickly.`;
    expect(traceable(answer).passed).toBe(false);
    const bullet = body.replace(
      "- The new rates apply",
      "- Senior citizens receive additional bonus interest across every tenure.\n- The new rates apply",
    );
    expect(traceable(bullet).passed).toBe(false);
  });
});

describe("attribution of partly verified figures", () => {
  const attribution = {
    // CPI 6.1% only in news reports; the RBI's 7.5% GDP forecast confirmed by its release.
    figures: ["6.1%", "7.5%"],
    confirmedText: "The Reserve Bank of India projected real GDP growth of 7.5% for FY27.",
  };

  it("flags a news-only figure stated as fact", () => {
    expect(
      unattributedSentences(
        "CPI inflation climbed to 6.1% in October. The RBI projects GDP growth of 7.5%.",
        attribution,
      ),
    ).toEqual(["CPI inflation climbed to 6.1% in October."]);
  });

  it("accepts it when attributed, and never asks the same of confirmed figures or headings", () => {
    expect(
      unattributedSentences(
        "According to media reports, CPI inflation climbed to 6.1% in October.\n## FAQs\n### Is 6.1% the highest?\nGDP growth is projected at 7.5%.",
        attribution,
      ),
    ).toEqual([]);
    expect(unattributedSentences("Inflation reportedly rose to 6.1%.", attribution)).toEqual([]);
  });

  it("is a check on drafts only when partly verified figures exist, and never blocks", () => {
    const draft = {
      headline: "CPI rises",
      summary: "CPI inflation climbed to 6.1% in October.",
      body: "CPI inflation climbed to 6.1% in October.",
      seoTitle: "CPI",
      seoDescription: "CPI",
      tags: ["CPI", "RBI"],
      claimIdsUsed: ["P1"],
    };
    const ctx = {
      allowedText: "CPI inflation climbed to 6.1% in October.",
      givenIds: ["P1"],
      copySources: [],
    };
    expect(runDraftChecks(draft, ctx).some((c) => c.check === "attributed")).toBe(false);
    const check = runDraftChecks(draft, { ...ctx, attribution }).find(
      (c) => c.check === "attributed",
    )!;
    expect(check.passed).toBe(false);
    expect(check.note).toMatch(/according to reports/);
  });
});

describe("FAQ count (at least 5)", () => {
  const faq = (n: number) =>
    Array.from({ length: n }, (_, i) => `### Question ${i + 1}?\n\nAnswer ${i + 1}.`).join("\n\n");

  it("counts only the ### questions under the FAQs heading", () => {
    expect(faqCount(body)).toBe(1);
    expect(faqCount(`Story.\n\n## FAQs\n\n${faq(5)}`)).toBe(5);
    // A ### subheading in the story, or a heading after the FAQs, isn't a question.
    expect(
      faqCount(`### Why now?\n\nStory.\n\n## FAQs\n\n${faq(2)}\n\n## More\n\n### Later?`),
    ).toBe(2);
    expect(faqCount("Story only, no FAQs.")).toBe(0);
  });

  it("flags fewer than 5 under lengths (advice only, never blocking)", () => {
    const draft = {
      headline: "H",
      summary: "S.",
      body: `${"word ".repeat(420)}\n\n## FAQs\n\n${faq(3)}`,
      seoTitle: "T",
      seoDescription: "D",
      tags: ["a", "b"],
      claimIdsUsed: ["K1"],
    };
    const ctx = { allowedText: "", givenIds: ["K1"], copySources: [] };
    const lengths = (b: string) =>
      runDraftChecks({ ...draft, body: b }, ctx).find((c) => c.check === "lengths")!;
    expect(lengths(draft.body).note).toContain("3 FAQs (at least 5)");
    expect(lengths(`${"word ".repeat(420)}\n\n## FAQs\n\n${faq(5)}`).note).not.toContain("FAQs");
  });
});
