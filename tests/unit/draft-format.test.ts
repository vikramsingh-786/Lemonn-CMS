// The draft body's Key takeaways and FAQs: headings aren't fact sentences for the traceability
// check, bullets and answers still are.
import { describe, expect, it, vi } from "vitest";
import {
  proseForTrace,
  runDraftChecks,
  unattributedSentences,
} from "@/features/research/draft-checks";
import { faqCount, seoTitleFollowsHeadline, takeawayCount } from "@/features/research/draft-limits";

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

describe("the analysis sections and the counts", () => {
  const article = [
    "Bank of Maharashtra raised fixed deposit rates, the bank said in an exchange filing.",
    "",
    "## Why it matters",
    "",
    "Higher deposit rates could typically draw savers towards term deposits.",
    "",
    "## What it means for investors",
    "",
    "Savers comparing options may look at the new slabs.",
    "",
    "## What's next",
    "",
    "The new rates apply from December 5, the bank said.",
    "",
    "## Key takeaways",
    "",
    "- One.",
    "- Two.",
    "* Three.",
    "",
    "## FAQs",
  ].join("\n");

  it("leaves the analysis sections out of the traceability check, and only those", () => {
    const prose = proseForTrace(article);
    expect(prose).not.toContain("draw savers");
    expect(prose).not.toContain("new slabs");
    expect(prose).toContain("raised fixed deposit rates");
    expect(prose).toContain("apply from December 5");
  });

  it("counts the bullets under Key takeaways", () => {
    expect(takeawayCount(article)).toBe(3);
    expect(takeawayCount("No takeaways here.")).toBe(0);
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

  it("flags FAQs and key takeaways other than 5 under lengths (advice only, never blocking)", () => {
    // The body format's other sections (body-format.ts), around 520 words of text.
    const prose = `${"word ".repeat(100)}\n\n${[
      "What happened",
      "Key details",
      "Background",
      "Why it matters",
      "What it means for investors",
      "What's next",
    ]
      .map((h) => `## ${h}\n\n${"word ".repeat(70)}`)
      .join("\n\n")}`;
    const takeaways = (n: number) =>
      `## Key takeaways\n\n${Array.from({ length: n }, (_, i) => `- Point ${i + 1}.`).join("\n")}`;
    const draft = {
      headline: "H",
      summary: "S.",
      body: `${prose}\n\n${takeaways(5)}\n\n## FAQs\n\n${faq(3)}`,
      seoTitle: "H",
      seoDescription: "D",
      tags: ["a", "b"],
      claimIdsUsed: ["K1"],
    };
    const ctx = { allowedText: "", givenIds: ["K1"], copySources: [] };
    const lengths = (b: string) =>
      runDraftChecks({ ...draft, body: b }, ctx).find((c) => c.check === "lengths")!;
    expect(lengths(draft.body).note).toContain("3 FAQs (5 needed)");
    expect(lengths(draft.body).note).not.toContain("takeaways");
    const good = `${prose}\n\n${takeaways(5)}\n\n## FAQs\n\n${faq(5)}`;
    expect(lengths(good).passed).toBe(true);
    expect(lengths(`${prose}\n\n${takeaways(3)}\n\n## FAQs\n\n${faq(6)}`).note).toBe(
      "6 FAQs (5 needed); 3 key takeaways (5 needed)",
    );
  });
});

describe("SEO title follows the headline", () => {
  it("is the headline itself when it fits, else the headline shortened in its own words", () => {
    const short = "SpiceJet appoints SRGA & Co as statutory auditor";
    expect(seoTitleFollowsHeadline(short, short)).toBe(true);
    expect(seoTitleFollowsHeadline(short, "SpiceJet Names SRGA & Co as Auditor")).toBe(false);
    const long =
      "SpiceJet appoints SRGA & Co as statutory auditor for five years after Walker Chandiok resigns";
    expect(seoTitleFollowsHeadline(long, "SpiceJet appoints SRGA & Co as statutory auditor")).toBe(
      true,
    );
    expect(seoTitleFollowsHeadline(long, "Airline names new audit firm")).toBe(false);
  });

  it("flags a different SEO title under lengths (advice only)", () => {
    const draft = {
      headline: "SpiceJet appoints SRGA & Co as statutory auditor",
      summary: "S.",
      body: "b",
      seoTitle: "SpiceJet Names SRGA & Co as Auditor",
      seoDescription: "D",
      tags: ["a", "b"],
      claimIdsUsed: ["K1"],
    };
    const lengths = runDraftChecks(draft, {
      allowedText: "",
      givenIds: ["K1"],
      copySources: [],
    }).find((c) => c.check === "lengths")!;
    expect(lengths.note).toContain("SEO title differs from the headline");
  });
});

describe("tracing Background, What's next and FAQ answers", () => {
  it("leaves their general sentences out, but still traces one with a figure", () => {
    const body = [
      "Intro.",
      "## Background",
      "Non-convertible debentures are debt instruments that cannot become shares.",
      "The company raised Rs 999 crore in 2019.",
      "## What's next",
      "Listing on an exchange usually follows such an allotment.",
      "## FAQs",
      "### What is a green shoe option?",
      "It lets an issuer accept more money than the base issue.",
    ].join("\n\n");
    const prose = proseForTrace(body);
    expect(prose).not.toContain("debt instruments");
    expect(prose).not.toContain("usually follows");
    expect(prose).not.toContain("base issue");
    expect(prose).toContain("Rs 999 crore");
  });
});
