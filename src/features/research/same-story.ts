import type { CandidateReport } from "./types";

/**
 * Whether two checked stories report the same event, so only one of them is drafted. Ranking merges
 * reports by headline words; reports worded differently ("RBI MPC hikes repo by 50 bps to 6%" and
 * "RBI raises repo rate by 0.50 percentage points to 6%") only meet after verification, when both
 * have entities and figures. Same event = a shared organisation AND a shared figure with a unit.
 */
export function sameStory(a: CandidateReport, b: CandidateReport): boolean {
  const names = organisationKeys(a);
  if (![...organisationKeys(b)].some((k) => names.has(k))) return false;
  const figures = figureKeys(a);
  return [...figureKeys(b)].some((f) => figures.has(f));
}

const SUFFIX = new Set(["ltd", "limited", "pvt", "private", "inc", "plc", "co"]);
const SMALL = new Set(["of", "and", "the", "for", "&"]);

/** Lower-cased names of the story's organisations, plus initials of 3+ word names ("rbi"). */
export function organisationKeys(c: CandidateReport): Set<string> {
  const raw = [
    ...c.entities,
    ...c.claims.filter((a) => a.authorityKind !== "exchange").map((a) => a.authority),
    ...c.claims.map((a) => a.parentName ?? ""),
  ];
  const keys = new Set<string>();
  for (const name of raw) {
    const words = name
      .toLowerCase()
      .replace(/[^a-z0-9& ]+/g, " ")
      .split(/\s+/)
      .filter((w) => w && !SUFFIX.has(w));
    if (words.length === 0) continue;
    keys.add(words.join(" "));
    const significant = words.filter((w) => !SMALL.has(w));
    if (significant.length >= 3) keys.add(significant.map((w) => w[0]).join(""));
  }
  return keys;
}

const FIGURE =
  /(₹|rs\.?\s*|inr\s*|\$|usd\s*)?(\d[\d,]*(?:\.\d+)?)\s*(%|percentage points?|per\s?cent\b|basis points?|bps|crores?|cr\b|lakh|billion|bn\b|million|mn\b|trillion)?/gi;

const UNIT: Record<string, string> = {
  "%": "%",
  percent: "%",
  percentagepoint: "pp",
  percentagepoints: "pp",
  basispoint: "bps",
  basispoints: "bps",
  bps: "bps",
  crore: "crore",
  crores: "crore",
  cr: "crore",
  lakh: "lakh",
  billion: "billion",
  bn: "billion",
  million: "million",
  mn: "million",
  trillion: "trillion",
};

/**
 * Figures with a unit or a currency, written one way: "₹2,994 crore", "Rs 2,994 cr" and "2,994
 * crore" → "2994crore"; "6.0%" → "6%"; "0.50 percentage points" → "50bps"; "₹1,400" → "inr1400". Bare numbers (years, counts) are
 * left out: two stories sharing "2026" are not the same event.
 */
export function figureKeys(c: Pick<CandidateReport, "headline" | "claims">): Set<string> {
  const texts = [
    c.headline,
    ...c.claims.filter((a) => a.materiality !== "low").flatMap((a) => a.figures),
  ];
  const keys = new Set<string>();
  for (const text of texts)
    for (const m of text.matchAll(FIGURE)) {
      const [, currency, digits, unit] = m;
      const n = Number(digits!.replace(/,/g, ""));
      if (!Number.isFinite(n)) continue;
      if (unit) {
        const u = UNIT[unit.toLowerCase().replace(/\s+/g, "")];
        // 0.50 percentage points = 50 bps.
        if (u === "pp") keys.add(`${Math.round(n * 100)}bps`);
        else if (u) keys.add(`${n}${u}`);
      } else if (currency) keys.add(`${/\$|usd/i.test(currency) ? "usd" : "inr"}${n}`);
    }
  return keys;
}
