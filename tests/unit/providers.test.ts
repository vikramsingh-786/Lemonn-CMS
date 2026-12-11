import { afterEach, describe, expect, it, vi } from "vitest";
import { extractClaims } from "@/features/research/gemini";
import { searchOfficial } from "@/features/research/tavily";
import { FetchError } from "@/lib/safe-fetch";

const KEY = "secret-key-123";
const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Tavily", () => {
  const access = () => ({ apiKey: KEY, spendCall: vi.fn() });

  it("retries a 429 (Retry-After honoured) and counts every attempt", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response("", { status: 429, headers: { "retry-after": "0" } }))
      .mockResolvedValueOnce(
        json({ results: [{ url: "https://www.bseindia.com/a.pdf", title: "t", content: "c" }] }),
      );
    vi.stubGlobal("fetch", fetch);
    const a = access();
    const results = await searchOfficial({ query: "q", domains: ["bseindia.com"] }, a);
    expect(results).toHaveLength(1);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(a.spendCall).toHaveBeenCalledTimes(2);
  });

  it("does not retry an auth error and never puts the key in the message", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("bad key " + KEY, { status: 401 })),
    );
    const err = await searchOfficial({ query: "q", domains: ["x.com"] }, access()).catch(
      (e: FetchError) => e,
    );
    expect(err).toBeInstanceOf(FetchError);
    expect((err as FetchError).kind).toBe("auth");
    expect((err as FetchError).message).not.toContain(KEY);
  });

  it("tells the caller when the plan's limit is reached (432), without retrying", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response("", { status: 432 }));
    vi.stubGlobal("fetch", fetch);
    const onQuota = vi.fn();
    const err = await searchOfficial(
      { query: "q", domains: ["x.com"] },
      { ...access(), onQuota },
    ).catch((e: FetchError) => e);
    expect((err as FetchError).kind).toBe("quota");
    expect(onQuota).toHaveBeenCalledWith(err);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("rejects a malformed response", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(json({ nope: true })));
    await expect(
      searchOfficial({ query: "q", domains: ["x.com"] }, access()),
    ).rejects.toMatchObject({ kind: "bad_response" });
  });

  it("gives up after 2 retries on timeouts", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn().mockRejectedValue(new DOMException("timed out", "TimeoutError"));
    vi.stubGlobal("fetch", fetch);
    const p = searchOfficial({ query: "q", domains: ["x.com"] }, access()).catch(
      (e: FetchError) => e,
    );
    await vi.runAllTimersAsync();
    expect(await p).toMatchObject({ kind: "timeout" });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("stops at the run budget", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const spendCall = () => {
      throw new FetchError("budget", "limit");
    };
    await expect(
      searchOfficial({ query: "q", domains: ["x.com"] }, { apiKey: KEY, spendCall }),
    ).rejects.toMatchObject({ kind: "budget" });
  });
});

describe("Gemini", () => {
  const access = () => ({ apiKey: KEY, model: "test-model", spendCall: vi.fn() });
  const story = { headline: "h", publisher: "p", text: "t" };
  const answer = (text: string, finishReason = "STOP") =>
    json({ candidates: [{ content: { parts: [{ text }] }, finishReason }] });

  it("says to top up when the prepaid credits are used up (402), without retrying", async () => {
    const fetch = vi.fn().mockResolvedValue(json({ error: { code: 402 } }, { status: 402 }));
    vi.stubGlobal("fetch", fetch);
    const err = await extractClaims(story, access()).catch((e: FetchError) => e);
    expect((err as FetchError).kind).toBe("payment");
    expect((err as FetchError).message).toMatch(/AI Studio → Billing/);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("parses valid structured output", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(answer(JSON.stringify({ entities: ["A"], claims: [] }))),
    );
    expect(await extractClaims(story, access())).toEqual({ entities: ["A"], claims: [] });
  });

  it("keeps the credited source, each claim's basis and date, and at most 6 claims", async () => {
    const claim = (i: number) => ({
      text: `Claim ${i}`,
      type: "earnings",
      materiality: "high",
      entities: ["A"],
      authority: "A",
      authorityKind: "company",
      figures: [],
      authorityWebsite: "",
      stage: "not_applicable",
      basis: "attributed",
      eventDate: "Q2 FY27",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        answer(
          JSON.stringify({
            originalSource: "PTI",
            entities: ["A"],
            claims: [1, 2, 3, 4, 5, 6, 7].map(claim),
          }),
        ),
      ),
    );
    const out = await extractClaims(story, access());
    expect(out.originalSource).toBe("PTI");
    expect(out.claims).toHaveLength(6);
    expect(out.claims[0]).toMatchObject({ basis: "attributed", eventDate: "Q2 FY27" });
  });

  it("treats malformed output as a failure (never guesses)", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(answer('{"entities": "oops"}')));
    await expect(extractClaims(story, access())).rejects.toMatchObject({ kind: "bad_response" });
  });

  it("retries a cut-off answer (MAX_TOKENS) once with twice the room, then fails", async () => {
    const fetch = vi.fn(async () => answer('{"entities": [', "MAX_TOKENS"));
    vi.stubGlobal("fetch", fetch);
    await expect(extractClaims(story, access())).rejects.toMatchObject({
      kind: "bad_response",
      message: "Gemini output was cut off (max tokens)",
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    const tokens = (call: number) =>
      JSON.parse(String((fetch.mock.calls[call] as unknown as [string, RequestInit])[1].body))
        .generationConfig.maxOutputTokens;
    expect(tokens(1)).toBe(tokens(0) * 2);
  });

  it("keeps the answer when the retry after a cut-off fits", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(answer('{"entities": [', "MAX_TOKENS"))
        .mockResolvedValueOnce(answer(JSON.stringify({ entities: [], claims: [] }))),
    );
    await expect(extractClaims(story, access())).resolves.toEqual({ entities: [], claims: [] });
  });

  it("honours the API's retryDelay on 429 and sends the key only as a header", async () => {
    vi.useFakeTimers();
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(json({ error: { details: [{ retryDelay: "3s" }] } }, { status: 429 }))
      .mockResolvedValueOnce(answer(JSON.stringify({ entities: [], claims: [] })));
    vi.stubGlobal("fetch", fetch);
    const p = extractClaims(story, access());
    await vi.advanceTimersByTimeAsync(3000);
    await expect(p).resolves.toEqual({ entities: [], claims: [] });
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).not.toContain(KEY);
    expect((init as RequestInit).headers).toMatchObject({ "x-goog-api-key": KEY });
  });
});
