import { describe, expect, it } from "vitest";
import { locateIssue } from "@/features/articles/locate";
import type { DraftCheck } from "@/features/research/types";

const faqs = (n: number) =>
  `## FAQs\n\n${Array.from({ length: n }, (_, i) => `### Question ${i + 1}?\n\nAnswer.`).join("\n\n")}`;

const fields = {
  headline: "Zee founder faced claims of about Rs 2,574 crore",
  summary:
    "About Rs 2,574 crore of claims relate to loans. Analysts expect revenue of Rs 9,999 crore.",
  body: [
    "The bench of Justice Grewal, judicial members Bachu Venkat Balaram Das and Mahendra Khandelwal Das, heard the plea.",
    "",
    "This is the biggest case so far. Investors may want to buy the shares.",
    "",
    faqs(3),
  ].join("\n"),
  seoTitle: "Zee founder faced claims of about Rs 2,574 crore", // the headline (it fits)
  seoDescription: "Claims of Rs 2,574 crore and Rs 9,999 crore.",
  category: "Company announcements",
  tags: ["Zee"],
};

const at = (spot: { field: keyof typeof fields; start: number; end: number }) =>
  (fields[spot.field] as string).slice(spot.start, spot.end);

const failed = (check: DraftCheck["check"], note: string, items?: string[]): DraftCheck => ({
  check,
  passed: false,
  note,
  ...(items && { items }),
});

describe("locateIssue: where a failed check's problem is", () => {
  it("finds every place a figure is, not inside a longer number", () => {
    const spots = locateIssue(failed("figures", "", ["9,999"]), fields);
    expect(spots.map((s) => [s.field, at(s)])).toEqual([
      ["summary", "9,999"],
      ["seoDescription", "9,999"],
    ]);
    // Older checks: read from the note.
    const fromNote = locateIssue(
      failed("figures", "Not in verified claims or evidence: 9,999, 12"),
      fields,
    );
    expect(fromNote.map(at)).toEqual(["9,999", "9,999"]);
  });

  it("finds copied words as written, though the check compares them in lower case", () => {
    const run =
      "justice grewal judicial members bachu venkat balaram das and mahendra khandelwal das";
    const [spot] = locateIssue(failed("no_copying", `Copied 12+ words: "${run}"`), fields);
    expect(spot!.field).toBe("body");
    expect(at(spot!)).toBe(
      "Justice Grewal, judicial members Bachu Venkat Balaram Das and Mahendra Khandelwal Das",
    );
  });

  it("finds advice and hype words, and whole sentences (also from a note cut at 120)", () => {
    expect(locateIssue(failed("no_advice", 'Advice language: "buy"'), fields).map(at)).toEqual([
      "buy",
    ]);
    expect(locateIssue(failed("no_hype", "", ["biggest"]), fields).map(at)).toEqual(["biggest"]);
    const sentence = "Analysts expect revenue of Rs 9,999 crore.";
    expect(locateIssue(failed("traceable", "", [sentence]), fields).map(at)).toEqual([sentence]);
    const long = fields.body.split("\n")[0]!;
    const note = `Not found in the claims or evidence: "${long.slice(0, 120)}"`;
    expect(locateIssue(failed("traceable", note), fields).map(at)).toEqual([long]);
  });

  it("points lengths at the FAQs heading, a title's part past its limit, or the body's end", () => {
    const spots = locateIssue(failed("lengths", "3 FAQs (at least 5)"), {
      ...fields,
      headline: "word ".repeat(24), // 120 chars
      seoTitle: "word ".repeat(11).trim(), // the headline shortened
    });
    expect(spots.map((s) => [s.field, s.start, s.end])).toEqual([
      ["headline", 110, 120],
      ["body", fields.body.indexOf("## FAQs"), fields.body.indexOf("## FAQs") + 7],
    ]);
    const short = { ...fields, body: `Short body.\n\n${faqs(5)}` };
    expect(locateIssue(failed("lengths", "body 20 words"), short)).toEqual([
      { field: "body", start: short.body.length, end: short.body.length },
    ]);
  });

  it("finds nothing once the text no longer has it, and nothing for a passed check", () => {
    expect(locateIssue(failed("no_hype", "", ["record"]), fields)).toEqual([]);
    expect(locateIssue({ check: "figures", passed: true, note: "" }, fields)).toEqual([]);
  });
});
