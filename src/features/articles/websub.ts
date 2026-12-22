import "server-only";
import { db } from "@/lib/db";
import { websubFeedUrl } from "@/lib/env";

/** Google's public WebSub hub, the one the website's feed names (<atom:link rel="hub">). */
export const WEBSUB_HUB_URL = "https://pubsubhubbub.appspot.com/";
/** The website caches its feed up to 60 seconds: a ping waits this long after a publish. */
export const WEBSUB_DELAY_MS = 2 * 60_000;
const ROW = "websub";
const TIMEOUT_MS = 10_000;

/**
 * WebSub (22 Dec 2026): tells Google's hub that the website's news feed changed, so Google News
 * (and feed readers) fetch it at once instead of at their next check (about hourly). Each tick: when
 * an article went live in WordPress after the last ping and at least WEBSUB_DELAY_MS ago, one ping
 * with only the feed's URL (hub.mode=publish). A failed ping is tried again on the next tick. The
 * first tick only marks the start, so older posts aren't pinged for. Never throws.
 */
export async function pingWebSub(
  now = Date.now(),
  fetchFn: typeof fetch = fetch,
): Promise<boolean> {
  try {
    // Inside the try: a bad WEBSUB_FEED_URL is logged, it never fails the tick.
    const feed = websubFeedUrl();
    if (!feed) return false;
    const upTo = new Date(now - WEBSUB_DELAY_MS);
    const row = await db().workerTick.findUnique({ where: { id: ROW } });
    if (!row) {
      await mark(upTo);
      return false;
    }
    const published = await db().article.count({
      where: { wpStatus: "publish", wpSentAt: { gt: row.at, lte: upTo } },
    });
    if (published === 0) return false;
    const response = await fetchFn(WEBSUB_HUB_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ "hub.mode": "publish", "hub.url": feed }).toString(),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      console.error("websub ping refused", response.status, await response.text().catch(() => ""));
      return false;
    }
    await mark(upTo);
    return true;
  } catch (e) {
    console.error("websub ping failed", e);
    return false;
  }
}

async function mark(at: Date): Promise<void> {
  await db().workerTick.upsert({ where: { id: ROW }, create: { id: ROW, at }, update: { at } });
}
