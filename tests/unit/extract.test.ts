import { describe, expect, it } from "vitest";
import { relevantExcerpt } from "@/features/research/extract";

describe("relevantExcerpt", () => {
  it("gives every claim its own passage, so a cover letter can't crowd out the results table", () => {
    const filler = (n: number) => "Lorem ipsum dolor sit amet consectetur. ".repeat(n);
    const text =
      "ASIAN PAINTS LIMITED 29th October 2026 To BSE Limited. Sub: Outcome of board meeting. " +
      filler(60) +
      "The Board declared an interim dividend of Rs 5.75 per share (575 percent). " +
      filler(200) +
      "Consolidated Net Profit 1,067.6 crore; Revenue from operations 9,976.5 crore. " +
      filler(60);
    const excerpt = relevantExcerpt(
      text,
      [
        {
          text: "Asian Paints declared an interim dividend of Rs 5.75 per share",
          figures: ["Rs 5.75", "575 percent"],
        },
        { text: "Asian Paints net profit rose to Rs 1,067.6 crore", figures: ["Rs 1,067.6 crore"] },
      ],
      2000,
    );
    expect(excerpt.length).toBeLessThanOrEqual(2000 + 20);
    expect(excerpt).toContain("5.75");
    expect(excerpt).toContain("1,067.6");
  });
});
