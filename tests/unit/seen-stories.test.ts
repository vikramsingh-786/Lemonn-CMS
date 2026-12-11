// Seen-stories memory: later runs skip stories an earlier run already verified. The pure parts run
// everywhere; the database parts run against the QA database (TEST_DATABASE_URL) and are skipped
// without one.
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { hasDb } from "./qa-db";

const {
  titleKey,
  dropSeen,
  draftedEvents,
  findSeen,
  rememberHandled,
  SEEN_DAYS,
  UNVERIFIED_RETRY_MS,
} = await import("@/features/research/seen-stories");
const { canonicalUrl } = await import("@/features/research/rank");
const { db } = await import("@/lib/db");

type Cluster = Parameters<typeof dropSeen>[0][number];
const item = (url: string, title: string) => ({
  url,
  title,
  snippet: "",
  publishedAt: "2026-12-03T04:00:00.000Z",
  sourceId: "mint-markets",
  publisher: "Mint",
  method: "sitemap" as const,
  topics: ["Company announcements"],
  canonical: canonicalUrl(url),
});
const cluster = (lead: ReturnType<typeof item>, ...others: ReturnType<typeof item>[]): Cluster => ({
  lead,
  others,
  words: [],
});

describe("seen stories (pure)", () => {
  it("compares headlines by their letters and digits only", () => {
    expect(titleKey("HDFC Bank Q2: profit rises 11% to Rs 18,641 crore")).toBe(
      "hdfc bank q2 profit rises 11 to rs 18641 crore",
    );
  });

  it("drops a story when any of its reports was seen, by URL or by headline", () => {
    const seenAt = new Date();
    const lookup = {
      byUrl: new Map([
        [canonicalUrl("https://www.livemint.com/a?utm_source=x"), { status: "verified", seenAt }],
      ]),
      byTitle: new Map([
        [
          titleKey("Infosys announces Rs 18,000 crore share buyback"),
          { status: "unverified", seenAt },
        ],
      ]),
    };
    const byUrl = cluster(
      item("https://economictimes.indiatimes.com/b", "HDFC Bank profit rises 11% in Q2"),
      item("https://livemint.com/a/", "HDFC Bank Q2 net profit up 11%"),
    );
    const byTitle = cluster(
      item("https://www.moneycontrol.com/c", "Infosys announces Rs 18,000 crore share buyback"),
    );
    const fresh = cluster(item("https://www.moneycontrol.com/d", "Meesho IPO subscribed 12 times"));
    const { fresh: kept, dropped } = dropSeen([byUrl, byTitle, fresh], lookup);
    expect(kept).toEqual([fresh]);
    expect(dropped.map((d) => d.seen.status)).toEqual(["verified", "unverified"]);
  });
});

const runIds: string[] = [];
afterAll(async () => {
  if (hasDb) await db().seenStory.deleteMany({ where: { runId: { in: runIds } } });
});

describe.skipIf(!hasDb)("seen stories (PostgreSQL)", () => {
  const run = (candidates: object[]) => {
    const runId = randomUUID();
    runIds.push(runId);
    return { runId, candidates } as unknown as Parameters<typeof rememberHandled>[0];
  };
  const candidate = (
    url: string,
    headline: string,
    status: string,
    others: [string, string][] = [],
    draftId: string | null = status === "verified" || status === "partially_verified" ? "d" : null,
  ) => ({
    url,
    headline,
    status,
    draftId,
    otherReports: others.map(([u, t]) => ({
      url: u,
      title: t,
      publisher: "ET",
      publishedAt: null,
    })),
  });
  const u = (path: string) => `https://www.livemint.com/test/${randomUUID()}/${path}`;

  it("keeps a drafted story's event for later runs, not an undrafted one's", async () => {
    const key = `test-${randomUUID()}|earnings`;
    const undrafted = `test-${randomUUID()}|ipo`;
    const first = run([
      { ...candidate(u("a"), "Tata Motors Q2 profit jumps 40%", "verified"), eventKeys: [key] },
      {
        ...candidate(u("b"), "Encube IPO subscribed 81 times", "unverified"),
        eventKeys: [undrafted],
      },
    ]);
    await rememberHandled(first, canonicalUrl);
    const later = await draftedEvents(randomUUID());
    expect(later).toContain(key);
    expect(later).not.toContain(undrafted);
    expect(await draftedEvents(first.runId)).not.toContain(key); // never the run's own
  });

  it("remembers decided stories (every report), skips failed ones, and never hides a run's own", async () => {
    const [lead, other, failed] = [u("lead"), u("other"), u("failed")];
    const first = run([
      candidate(lead, "Tata Motors Q2 net profit jumps 40% to Rs 5,000 crore", "verified", [
        [other, "Tata Motors profit jumps 40% in September quarter"],
      ]),
      candidate(
        failed,
        "Wipro wins Rs 2,000 crore order from European bank",
        "verification_failed",
      ),
    ]);
    await rememberHandled(first, canonicalUrl);
    await rememberHandled(first, canonicalUrl); // repeating adds nothing

    const urls = [lead, other, failed].map(canonicalUrl);
    const later = await findSeen(randomUUID(), urls, []);
    expect([...later.byUrl.keys()].sort()).toEqual(
      [canonicalUrl(lead), canonicalUrl(other)].sort(),
    );
    expect(later.byUrl.get(canonicalUrl(lead))?.status).toBe("verified");

    const own = await findSeen(first.runId, urls, []);
    expect(own.byUrl.size).toBe(0); // a resumed run keeps its own stories
  });

  it("matches a same headline at another URL only within a day and with 5+ words", async () => {
    const title = "SEBI tightens rules for SME IPO listings from January";
    await rememberHandled(run([candidate(u("sebi"), title, "partially_verified")]), canonicalUrl);
    await rememberHandled(
      run([candidate(u("short"), "Stocks to watch today", "verified")]),
      canonicalUrl,
    );

    const now = await findSeen(randomUUID(), [], [title, "Stocks to watch today"]);
    expect(now.byTitle.get(titleKey(title))?.status).toBe("partially_verified");
    expect(now.byTitle.has(titleKey("Stocks to watch today"))).toBe(false);

    const twoDaysLater = await findSeen(randomUUID(), [], [title], Date.now() + 2 * 86_400_000);
    expect(twoDaysLater.byTitle.size).toBe(0);
  });

  it("leaves a verified story that wasn't drafted for the next run", async () => {
    const story = u("undrafted");
    await rememberHandled(
      run([
        candidate(story, "Infosys wins Rs 1,500 crore deal from a US bank", "verified", [], null),
      ]),
      canonicalUrl,
    );
    expect((await findSeen(randomUUID(), [canonicalUrl(story)], [])).byUrl.size).toBe(0);
  });

  it("checks an unverified story again after six hours, then restarts the clock", async () => {
    const story = u("unverified");
    const first = run([candidate(story, "Unconfirmed report on a bank merger", "unverified")]);
    await rememberHandled(first, canonicalUrl);
    const url = canonicalUrl(story);
    expect((await findSeen(randomUUID(), [url], [])).byUrl.size).toBe(1); // skipped for now
    const later = Date.now() + UNVERIFIED_RETRY_MS + 60_000;
    expect((await findSeen(randomUUID(), [url], [], later)).byUrl.size).toBe(0); // checked again
    // Checked again by another run, still unverified: skipped for another six hours.
    const second = run([candidate(story, "Unconfirmed report on a bank merger", "unverified")]);
    await rememberHandled(second, canonicalUrl);
    expect((await findSeen(randomUUID(), [url], [])).byUrl.get(url)?.status).toBe("unverified");
  });

  it(`forgets stories after ${SEEN_DAYS} days`, async () => {
    const old = u("old");
    const r = run([candidate(old, "Old story about a merger between two banks", "verified")]);
    await rememberHandled(r, canonicalUrl);
    await db().seenStory.update({
      where: { url: canonicalUrl(old) },
      data: { seenAt: new Date(Date.now() - (SEEN_DAYS + 1) * 86_400_000) },
    });
    const found = await findSeen(randomUUID(), [canonicalUrl(old)], []);
    expect(found.byUrl.size).toBe(0);
    expect(await db().seenStory.count({ where: { url: canonicalUrl(old) } })).toBe(0);
  });
});
