import { describe, expect, it } from "vitest";
import { geminiCallUsd, imageUsd, tokenPrice } from "@/features/research/pricing";

describe("API prices", () => {
  it("prices Gemini 3.8 Flash at the introductory rate until 2027, then the standard one", () => {
    expect(tokenPrice("gemini-3.8-flash", new Date("2026-12-31T23:00:00+05:30"))).toMatchObject({
      input: 0.75,
      output: 3.75,
    });
    expect(tokenPrice("gemini-3.8-flash", new Date("2027-01-01T00:00:00+05:30"))).toMatchObject({
      input: 1.5,
      output: 7.5,
    });
  });

  it("charges the prompt at the input price and the answer and thinking at the output price", () => {
    const usd = geminiCallUsd(
      "gemini-3.5-flash-lite",
      { promptTokenCount: 1_000_000, candidatesTokenCount: 200_000, thoughtsTokenCount: 200_000 },
      new Date("2026-12-10"),
    );
    expect(usd).toBeCloseTo(0.3 + 0.4 * 2.5);
    expect(geminiCallUsd("gemini-3.8-flash", null, new Date())).toBe(0);
    // An unknown model is priced high rather than free.
    expect(
      geminiCallUsd("some-new-model", { promptTokenCount: 1_000_000 }, new Date()),
    ).toBeCloseTo(1.5);
    expect(imageUsd("gemini-nano-banana-2.1")).toBe(0.034);
  });
});
