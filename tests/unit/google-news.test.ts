import { describe, expect, it } from "vitest";
import { withoutPublisher } from "@/features/research/google-news";

describe("Google News headlines", () => {
  it("drops the publisher Google News appends", () => {
    expect(withoutPublisher("Infosys announces buyback - Moneycontrol")).toBe(
      "Infosys announces buyback",
    );
    expect(withoutPublisher("RBI hikes repo rate by 50 bps | The Economic Times")).toBe(
      "RBI hikes repo rate by 50 bps",
    );
    expect(withoutPublisher("Sensex, Nifty end higher")).toBe("Sensex, Nifty end higher");
  });
});
