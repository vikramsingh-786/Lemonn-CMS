// Official document index: feed parsing (pure) and polling/saving against the QA database
// (TEST_DATABASE_URL; skipped without one). No network: fetchApproved is mocked.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/safe-fetch", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/safe-fetch")>()),
  fetchApproved: vi.fn(),
}));

import { hasDb } from "./qa-db";

const idx = await import("@/features/research/official-index");
const safeFetch = await import("@/lib/safe-fetch");
const { db } = await import("@/lib/db");

// The RBI press release feed's real shape (3 Dec 2026): CDATA, HTML descriptions, no time zone.
const RBI = `<?xml version="1.0" encoding="utf-8"?><rss version="2.0"><channel><title>PRESS RELEASES FROM RBI</title>
<item><title><![CDATA[RBI to conduct Overnight Variable Rate Repo (VRR) auction under LAF on December 03, 2026]]></title>
<description><![CDATA[<table width="100%"><tr><td><p>The Reserve Bank will conduct &#8377;50,000 crore auction&rsquo;s first tranche.</p></td></tr></table>]]></description>
<link>https://www.rbi.org.in/scripts/BS_PressReleaseDisplay.aspx?prid=64106</link>
<pubDate>Wed, 02 Dec 2026 19:05:00</pubDate></item>
<item><title><![CDATA[No date here]]></title><link>https://www.rbi.org.in/x</link></item>
</channel></rss>`;

const GENERIC = `<rss><channel>
<item><title>SEBI issues circular on SME IPO disclosures &amp; listing</title>
<link>https://www.sebi.gov.in/legal/circulars/dec-2026/x_1.html</link>
<guid isPermaLink="false">sebi-123</guid>
<pubDate>Tue, 01 Dec 2026 18:30:00 +0530</pubDate></item>
<item><title>Plain http link is skipped</title><link>http://example.com/a</link><pubDate>Tue, 01 Dec 2026 10:00:00 GMT</pubDate></item>
</channel></rss>`;

describe("official feeds (pure)", () => {
  it("reads RBI's feed: CDATA titles, HTML descriptions, dates without a zone as IST", () => {
    const [e, ...rest] = idx.parseRss(RBI);
    expect(rest).toHaveLength(0); // the undated item is skipped
    expect(e).toMatchObject({
      title:
        "RBI to conduct Overnight Variable Rate Repo (VRR) auction under LAF on December 03, 2026",
      link: "https://www.rbi.org.in/scripts/BS_PressReleaseDisplay.aspx?prid=64106",
      externalId: "https://www.rbi.org.in/scripts/BS_PressReleaseDisplay.aspx?prid=64106",
      publishedAt: "2026-12-02T13:35:00.000Z", // 19:05 IST
    });
    expect(e!.summary).toBe("The Reserve Bank will conduct ₹50,000 crore auction’s first tranche.");
  });

  it("reads generic RSS: guid as id, entities decoded, explicit zones kept, http links skipped", () => {
    const entries = idx.parseRss(GENERIC);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      externalId: "sebi-123",
      title: "SEBI issues circular on SME IPO disclosures & listing",
      publishedAt: "2026-12-01T13:00:00.000Z",
    });
  });

  it("parses Indian feed dates", () => {
    expect(idx.feedDate("Wed, 02 Dec 2026 19:05:00")).toBe("2026-12-02T13:35:00.000Z");
    expect(idx.feedDate("Wed, 02 Dec 2026 19:05:00 IST")).toBe("2026-12-02T13:35:00.000Z");
    expect(idx.feedDate("2026-12-02T19:05:00")).toBe("2026-12-02T13:35:00.000Z");
    expect(idx.feedDate("Wed, 02 Dec 2026 13:35:00 GMT")).toBe("2026-12-02T13:35:00.000Z");
    expect(idx.feedDate("not a date")).toBeNull();
    expect(idx.feedDate("")).toBeNull();
  });

  it("keeps entries longer than verification's lookup window (3 days before, 1 after a story)", () => {
    // Lookups reach at most ~5 days back from today (a day-old story, 3 days before it, plus a
    // late run): entries must outlive that, but no longer than needed (cached PDF text is large).
    expect(idx.KEEP_DAYS).toBeGreaterThanOrEqual(7);
    expect(idx.KEEP_DAYS).toBeLessThanOrEqual(30);
  });

  it("reads the exchange feeds only when switched on", () => {
    expect(idx.enabledFeeds(false).map((f) => f.source)).toEqual(["sebi", "rbi"]);
    expect(
      idx
        .enabledFeeds(true)
        .map((f) => f.id)
        .sort(),
    ).toEqual(["bse-results", "nse-announcements", "nse-results", "rbi-press", "sebi"]);
  });
});

describe.skipIf(!hasDb)("official feeds (PostgreSQL)", () => {
  const fetchMock = vi.mocked(safeFetch.fetchApproved);
  const respond = (xml: string) =>
    fetchMock.mockImplementation(async (url) => ({
      url,
      kind: "xml" as const,
      bytes: new TextEncoder().encode(xml),
    }));
  const cleanup = async () => {
    await db().officialDocument.deleteMany({ where: { feed: { in: ["sebi", "rbi-press"] } } });
    await db().officialFeedState.deleteMany({ where: { feed: { in: ["sebi", "rbi-press"] } } });
  };
  beforeEach(async () => {
    fetchMock.mockReset();
    vi.stubEnv("OFFICIAL_FEEDS_EXCHANGES", "0");
    await cleanup();
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(cleanup);

  it("saves new entries once, polls each feed at most every 15 minutes, skips exchanges when off", async () => {
    respond(RBI);
    const now = Date.parse("2026-12-03T06:00:00Z");
    expect(await idx.pollOfficialFeeds({ now })).toEqual([
      { feed: "sebi", status: "ok", added: 1 },
      { feed: "rbi-press", status: "ok", added: 1 },
    ]);
    const urls = fetchMock.mock.calls.map(([url]) => url);
    expect(urls).toHaveLength(2);
    expect(urls.some((u) => /bseindia|nseindia/.test(u))).toBe(false);

    expect(await idx.pollOfficialFeeds({ now: now + 5 * 60_000 })).toEqual([]); // too soon
    expect(fetchMock).toHaveBeenCalledTimes(2);

    expect(await idx.pollOfficialFeeds({ now: now + 16 * 60_000 })).toEqual([
      { feed: "sebi", status: "ok", added: 0 }, // already saved
      { feed: "rbi-press", status: "ok", added: 0 },
    ]);
    expect(await db().officialDocument.count({ where: { feed: "rbi-press" } })).toBe(1);
  });

  it("records a failing feed without stopping the others", async () => {
    fetchMock.mockImplementation(async (url) => {
      if (url.includes("sebi")) throw new safeFetch.FetchError("timeout", "timed out");
      return { url, kind: "xml" as const, bytes: new TextEncoder().encode(RBI) };
    });
    const results = await idx.pollOfficialFeeds({ now: Date.parse("2026-12-03T06:00:00Z") });
    expect(results).toEqual([
      { feed: "sebi", status: "failed", message: "timed out" },
      { feed: "rbi-press", status: "ok", added: 1 },
    ]);
    const state = await db().officialFeedState.findUnique({ where: { feed: "sebi" } });
    expect(state).toMatchObject({ lastError: "timed out", lastSuccessAt: null });
  });

  it("finds documents by source, date and subject words, and forgets old ones", async () => {
    const now = Date.parse("2026-12-03T06:00:00Z");
    const rbi = idx.OFFICIAL_FEEDS.find((f) => f.id === "rbi-press")!;
    await idx.saveEntries(rbi, idx.parseRss(RBI));
    await idx.saveEntries(rbi, [
      {
        externalId: "old-entry",
        title: "RBI repo auction from long ago",
        link: "https://www.rbi.org.in/old",
        summary: "",
        publishedAt: new Date(now - (idx.KEEP_DAYS + 20) * 86_400_000).toISOString(),
      },
    ]);
    const window = { from: new Date(now - 3 * 86_400_000), to: new Date(now) };
    const found = await idx.findOfficialDocuments({
      sources: ["rbi"],
      ...window,
      words: ["repo", "auction"],
    });
    expect(found.map((d) => d.url)).toEqual([
      "https://www.rbi.org.in/scripts/BS_PressReleaseDisplay.aspx?prid=64106",
    ]);
    expect(
      await idx.findOfficialDocuments({ sources: ["rbi"], ...window, words: ["IPO"] }),
    ).toEqual([]);
    expect(await idx.findOfficialDocuments({ sources: ["sebi"], ...window })).toEqual([]);

    respond(RBI);
    await idx.pollOfficialFeeds({ now, force: true });
    expect(await db().officialDocument.count({ where: { externalId: "old-entry" } })).toBe(0);
  });
});
