import { describe, expect, it } from "vitest";
import { chooseOfficialDomain } from "@/features/research/official-domains";

describe("chooseOfficialDomain", () => {
  it("prefers the main site over a country site that ranks higher", () => {
    const check = chooseOfficialDomain(
      "Asian Paints Ltd",
      ["www.asianpaints.com.sg", "www.asianpaints.com"],
      "",
    );
    expect(check.domain).toBe("asianpaints.com");
  });

  it("falls back to a country site when no main site ranks", () => {
    expect(
      chooseOfficialDomain("Pine Labs", ["www.pinelabs.my", "en.wikipedia.org"], "").domain,
    ).toBe("pinelabs.my");
  });
});
