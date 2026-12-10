/**
 * What the paid APIs cost, to show money spent on the usage card. List prices (USD), checked
 * 10 Dec 2026 on cloud.google.com/vertex-ai/generative-ai/pricing (Global, Standard) and the
 * Tavily plan the team pays. Estimates: the real bill is in Google AI Studio and Tavily.
 */

/** USD per 1M tokens. `until`: the price applies to calls before this date (IST midnight). */
type TokenPrice = { until?: string; input: number; output: number };

export const GEMINI_TOKEN_PRICES: Record<string, readonly TokenPrice[]> = {
  // Introductory price through 31 Dec 2026, then the standard one.
  "gemini-3.8-flash": [
    { until: "2027-01-01", input: 0.75, output: 3.75 },
    { input: 1.5, output: 7.5 },
  ],
  "gemini-3.5-flash-lite": [{ input: 0.3, output: 2.5 }],
};

/** A model not listed above: priced as the reasoning model at its standard price (on the high side). */
const UNKNOWN_MODEL: TokenPrice = { input: 1.5, output: 7.5 };

/** USD per banner picture (1K output: 1,120 tokens at $30 per 1M). */
export const GEMINI_IMAGE_PRICES: Record<string, number> = {
  "gemini-nano-banana-2.1": 0.034,
  "gemini-nano-banana-3": 0.034,
};
const UNKNOWN_IMAGE_MODEL = 0.067;

/** Tavily Project plan: $30 a month for 4,000 credits; a basic search is 1 credit. */
export const TAVILY_SEARCH_USD = 30 / 4000;

/** The token price of `model` for a call at `at`. */
export function tokenPrice(model: string, at: Date): TokenPrice {
  const prices = GEMINI_TOKEN_PRICES[model];
  if (!prices) return UNKNOWN_MODEL;
  return (
    prices.find((p) => !p.until || at < new Date(`${p.until}T00:00:00+05:30`)) ?? UNKNOWN_MODEL
  );
}

/**
 * USD of one Gemini text call from the token counts Gemini reported: the prompt at the input price,
 * the answer and the model's thinking at the output price.
 */
export function geminiCallUsd(
  model: string,
  usage: Record<string, unknown> | null | undefined,
  at: Date,
): number {
  if (!usage) return 0;
  const n = (key: string) => (typeof usage[key] === "number" ? (usage[key] as number) : 0);
  const price = tokenPrice(model, at);
  return (
    (n("promptTokenCount") * price.input +
      (n("candidatesTokenCount") + n("thoughtsTokenCount")) * price.output) /
    1_000_000
  );
}

/** USD of one banner picture. */
export function imageUsd(model: string): number {
  return GEMINI_IMAGE_PRICES[model] ?? UNKNOWN_IMAGE_MODEL;
}
