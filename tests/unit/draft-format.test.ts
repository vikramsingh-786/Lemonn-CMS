// The draft body's Key takeaways and FAQs: headings aren't fact sentences for the traceability
// check, bullets and answers still are.
import { describe, expect, it, vi } from "vitest";
import { proseForTrace, runDraftChecks } from "@/features/research/draft-checks";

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
