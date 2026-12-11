/**
 * The event a checked story is about, and whether a draft of it would be about that event. Pure (no
 * database), so verification, the draft queue and tests share it.
 *
 * 11 Dec 2026 run: two Encube drafts (debut and subscription) and two TVS drafts of one event, and
 * drafts led by an old side detail ("subscribed 81.84 times") while the headline was the listing.
 */
import { normalizeCompany } from "./company-name";
import { figureKeys } from "./same-story";
import type { CandidateReport, ClaimAssessment } from "./types";

const DAY_MS = 24 * 3_600_000;
/** A main claim dated this long before the story is an old event retold, not news. */
export const STALE_EVENT_DAYS = 3;

/** Company claim types with one event per company at a time (an IPO, a quarter's results). */
const EVENT_TYPES = new Set([
  "earnings",
  "ipo",
  "acquisition",
  "corporate_action",
  "leadership_change",
]);

/** Corporate actions told apart, so a dividend and a buyback in the same week are two events. */
const ACTIONS: [string, RegExp][] = [
  ["ofs", /\boffer for sale\b|\bofs\b/i],
  ["qip", /\bqip\b|qualified institutional/i],
  ["buyback", /\bbuy-?back\b/i],
  ["dividend", /\bdividend\b/i],
  ["split", /\bstock split\b|\bsplit\b/i],
  ["bonus", /\bbonus\b/i],
  ["rights", /\brights issue\b/i],
  ["stake", /\bstake\b|\bblock deal\b|\bbulk deal\b/i],
  ["fundraise", /\braises?\b|\bfund ?rais|\bncd\b|\bbonds?\b/i],
];

const STOP = new Set(
  "a an and the of to in on for at by with from as is are was were its it has have after over".split(
    " ",
  ),
);
const words = (s: string) =>
  new Set(
    (
      s
        .toLowerCase()
        .replace(/(\d),(?=\d)/g, "$1")
        .match(/[\p{L}\p{N}.%]+/gu) ?? []
    ).filter((w) => !STOP.has(w)),
  );

/**
 * The claim that states the headline's news: the one sharing the most words with the headline
 * (ties: the earlier one; extraction lists the main claim first). Null when the story has none.
 */
export function mainClaim(c: Pick<CandidateReport, "headline" | "claims">): ClaimAssessment | null {
  const head = words(c.headline);
  let best: ClaimAssessment | null = null;
  let bestScore = -1;
  for (const a of c.claims) {
    if (a.basis === "opinion") continue;
    let score = 0;
    for (const w of words(a.claim)) if (head.has(w)) score++;
    // A results-and-shares headline is about the results: a price move wins only outright.
    if (a.type === "market_movement") score -= 0.5;
    if (score > bestScore) {
      best = a;
      bestScore = score;
    }
  }
  return best;
}

/**
 * The event a story reports, as keys: "encube ethicals|ipo" for a company event (one per company
 * at a time: results, an IPO, a named corporate action), otherwise the organisation, the kind of
 * claim and each figure of the main claim ("reserve bank of india|regulation|25bps"), since a
 * regulator issues several unrelated orders a day. Two stories sharing a key report one event.
 * Empty for a share move, an opinion, or a claim with no figure to tell events apart.
 */
export function eventKeys(c: Pick<CandidateReport, "headline" | "claims">): string[] {
  const main = mainClaim(c);
  if (!main || main.type === "market_movement" || main.basis === "opinion") return [];
  const org = normalizeCompany(main.parentName || main.authority);
  if (!org) return [];
  if (main.authorityKind === "company" && EVENT_TYPES.has(main.type)) {
    if (main.type !== "corporate_action") return [`${org}|${main.type}`];
    const text = `${c.headline} ${main.claim}`;
    const action = ACTIONS.find(([, re]) => re.test(text));
    if (action) return [`${org}|${action[0]}`];
    // An unnamed corporate action: told apart by its figures, like any other event.
  }
  const figures = figureKeys({ headline: "", claims: [{ ...main, materiality: "high" }] });
  return [...figures].map((f) => `${org}|${main.type}|${f}`);
}

/** Whether two stories' event keys meet (eventKeys). */
export function sameEvent(a: readonly string[] | undefined, b: readonly string[] | undefined) {
  return !!a && !!b && a.some((k) => b.includes(k));
}

const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
const MONTH =
  "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const MONTH_DAY = new RegExp(`\\b${MONTH}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?`, "i");
const DAY_MONTH = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${MONTH}(?:,?\\s+(\\d{4}))?`, "i");

/**
 * A calendar date in an extracted eventDate ("October 28", "28 Oct 2026"), in the story's year
 * unless given. A date more than two months after the story is last year's. Null when the text has
 * no day and month ("Q2 FY27", "on Tuesday").
 */
export function parseEventDate(text: string, storyTime: number): Date | null {
  let month: string | undefined, day: string | undefined, year: string | undefined;
  const md = MONTH_DAY.exec(text);
  const dm = DAY_MONTH.exec(text);
  if (md) [, month, day, year] = md;
  else if (dm) [, day, month, year] = dm;
  else return null;
  const m = MONTHS.indexOf(month!.slice(0, 3).toLowerCase());
  const d = Number(day);
  if (m < 0 || d < 1 || d > 31) return null;
  const story = new Date(storyTime);
  let y = year ? Number(year) : story.getUTCFullYear();
  let date = Date.UTC(y, m, d);
  if (!year && date > storyTime + 60 * DAY_MS) date = Date.UTC(--y, m, d);
  return new Date(date);
}

const CONFIRMED = new Set(["verified", "partially_verified"]);

/**
 * Why a checked story should not be drafted even with verified claims, or null when it may be:
 * its headline news is a share-price move or opinion (never confirmed officially), its headline
 * news was not confirmed (the draft would be about a side detail), or that news is an old event.
 */
export function draftBlock(
  c: Pick<CandidateReport, "headline" | "claims" | "publishedAt">,
  now = Date.now(),
): string | null {
  const main = mainClaim(c);
  if (!main) return "No claim states the headline's news.";
  const quoted = `“${main.claim.slice(0, 120)}${main.claim.length > 120 ? "…" : ""}”`;
  if (main.type === "market_movement")
    return `The headline's news is a share-price or market move (${quoted}), which official sources don't confirm; a draft would be about a side detail.`;
  if (!CONFIRMED.has(main.status))
    return `The headline's news (${quoted}) was not confirmed, so a draft would be about a side detail.`;
  if (main.basis !== "forecast" && main.eventDate) {
    const storyTime = c.publishedAt ? Date.parse(c.publishedAt) : now;
    const when = parseEventDate(main.eventDate, Number.isNaN(storyTime) ? now : storyTime);
    if (
      when &&
      when.getTime() < (Number.isNaN(storyTime) ? now : storyTime) - STALE_EVENT_DAYS * DAY_MS
    )
      return `The headline's news happened on ${when.toISOString().slice(0, 10)}, more than ${STALE_EVENT_DAYS} days before the story: old news.`;
  }
  return null;
}
