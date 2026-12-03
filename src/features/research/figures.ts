/**
 * Deterministic figure checks: does an official text contain a claim's number/date/unit?
 * Pure functions (no I/O) so the gate's decisions are reproducible and testable.
 */

/**
 * found: the text confirms it. Otherwise `note` says why; `contradicts` when the text states the
 * opposite (a decline for a rise, a loss for a profit, the other comparison basis), as opposed to
 * merely not stating it.
 */
export type FigureCheck = { found: boolean; note: string; contradicts?: boolean };

const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];
const MONTH_RE = MONTHS.map((m) => `${m}|${m.slice(0, 3)}${m === "september" ? "t?" : ""}`).join(
  "|",
);

/** Unit families and their value in crore (Indian reports mix crore, lakh, million and billion). */
const UNIT_IN_CRORE: Record<string, number> = {
  // Compound units first: "₹1.2 lakh crore" is 1,20,000 crore, not 1.2 crore.
  "lakh crore": 100_000,
  "thousand crore": 1_000,
  trillion: 100_000,
  crore: 1,
  lakh: 0.01,
  million: 0.1,
  billion: 100,
  thousand: 0.0001,
};
const UNIT_WORDS: Record<string, string> = {
  "lakh crore": "(?:lakhs?|lacs?)\\s*(?:crores?|cr\\.?)",
  "thousand crore": "thousand\\s*(?:crores?|cr\\.?)",
  trillion: "trillions?|tn",
  crore: "crores?|cr\\.?",
  lakh: "lakhs?|lacs?",
  million: "millions?|mn|mln",
  billion: "billions?|bn",
  thousand: "thousands?|'?000s?",
};
/** A simple unit followed by crore is part of a compound unit ("1.2 lakh crore" is not 1.2 lakh). */
const NOT_COMPOUND = "(?!\\s*(?:crores?|cr\\.?)(?![\\p{L}]))";

export type Currency = "INR" | "USD" | "EUR" | "GBP" | "JPY";
const CURRENCIES: [Currency, RegExp][] = [
  ["USD", /us\$|\$|\busd\b|\bdollars?\b/i],
  ["INR", /₹|\brs\b\.?|\binr\b|\brupees?\b/i],
  ["EUR", /€|\beur\b|\beuros?\b/i],
  ["GBP", /£|\bgbp\b|\bpounds?\b/i],
  ["JPY", /¥|\bjpy\b|\byen\b/i],
];

/** The currency a figure or a snippet of text names, if any. */
export function currencyOf(s: string): Currency | null {
  return CURRENCIES.find(([, re]) => re.test(s))?.[0] ?? null;
}

/**
 * Currency written right next to the number at `pos` (just before it, or in the two words after
 * it: "Rs 100 million", "100 million dollars"); null when none is written there.
 */
function currencyAt(text: string, pos: number): Currency | null {
  const before =
    text
      .slice(Math.max(0, pos - 12), pos)
      .match(/(?:us\$|[$₹€£¥]|\b(?:rs|inr|usd|eur|gbp)\b\.?)\s*$/i)?.[0] ?? "";
  const after = (text.slice(pos).match(/^[\d,.]+\s*(?:[\p{L}]+\.?\s*){0,2}/u)?.[0] ?? "").replace(
    /^[\d,.]+/,
    "",
  );
  return currencyOf(before) ?? currencyOf(after);
}

export function unitOf(s: string): string | null {
  for (const [unit, words] of Object.entries(UNIT_WORDS)) {
    if (new RegExp(`(?<![\\p{L}])(?:${words})(?![\\p{L}])`, "iu").test(s)) return unit;
  }
  return null;
}

/** Comma-insensitive number pattern: "1377" matches "1,377" and "1,37,7"; decimals exact. */
function numberPattern(value: string): string {
  const [int, dec] = value.replace(/,/g, "").split(".");
  const body = [...int!].join(",?");
  return `(?<![\\d.,])${body}${dec ? `\\.${dec}` : ""}(?![\\d]|\\.\\d)`;
}

function has(text: string, pattern: string): boolean {
  return new RegExp(pattern, "iu").test(text);
}

/** Date-like figure → patterns for the common ways filings write it; null if not a date. */
function datePatterns(figure: string): string[] | null {
  const f = figure
    .toLowerCase()
    .replace(/(\d)(st|nd|rd|th)\b/g, "$1")
    .replace(/,/g, " ");
  const monthIdx = MONTHS.findIndex((m) => new RegExp(`\\b(?:${m}|${m.slice(0, 3)})\\b`).test(f));
  const fy = f.match(/fy\s?'?(\d{2,4})\b/);
  const quarter = f.match(/\bq([1-4])(?=\s*fy|\b)/);
  const span = f.match(/\b(20\d{2})\s*[-–/]\s*(\d{2,4})\b/);

  if (quarter && fy) {
    const yy = fy[1]!.slice(-2);
    return [`q${quarter[1]}\\s*(?:fy\\s*'?(?:20)?${yy})`, `q${quarter[1]}\\s*(?:20)?${yy}`];
  }
  if (span) {
    const [, a, b] = span;
    const bb = b!.slice(-2);
    return [`${a}\\s*[-–/]\\s*(?:20)?${bb}`, `fy\\s*'?(?:20)?${bb}`];
  }
  if (fy && monthIdx < 0) {
    const yy = fy[1]!.slice(-2);
    return [`fy\\s*'?(?:20)?${yy}`, `20${Number(yy) - 1}\\s*[-–/]\\s*(?:20)?${yy}`];
  }
  if (monthIdx < 0) return null;

  const month = `(?:${MONTHS[monthIdx]}|${MONTHS[monthIdx]!.slice(0, 3)}\\.?${monthIdx === 8 ? "|sept\\.?" : ""})`;
  const day = f.match(/\b(\d{1,2})\b(?!\d)/)?.[1];
  const year = f.match(/\b(20\d{2})\b/)?.[1];
  const ord = "(?:st|nd|rd|th)?";
  if (!day) return year ? [`${month}\\s*,?\\s*${year}`] : [`\\b${month}\\b`];
  const d = Number(day);
  const mm = String(monthIdx + 1).padStart(2, "0");
  const dd = String(d).padStart(2, "0");
  const patterns = [
    `(?<!\\d)0?${d}${ord}\\s*(?:of\\s+)?${month}${year ? `\\s*,?\\s*${year}` : ""}`,
    `${month}\\s*0?${d}${ord}${year ? `\\s*,?\\s*${year}` : ""}(?!\\d)`,
  ];
  if (year) patterns.push(`(?<!\\d)${dd}[./-]${mm}[./-]${year}`, `(?<!\\d)${year}-${mm}-${dd}`);
  return patterns;
}

/**
 * Is `figure` (as written in the claim) present in `text`?
 * - Dates: matched across formats ("2 December 2026", "December 2, 2026", "02.12.2026").
 * - Percent: the number must be followed by % / per cent; percentage points need pp/bps wording.
 * - Amounts with a unit: the number next to the same unit, or the exact conversion
 *   (₹1,377 crore = 13,770 million = 1,37,700 lakh), or the bare number when the text states the
 *   unit elsewhere (filing tables say "Rs. in crore" once in the header).
 * - Anything else: every number present (commas ignored), or the words case-insensitively.
 * `siblings`: the claim's other figures. A percent change missing from the text still counts when
 * it computes from one of the claim's amounts and a comparison value next to it (see below).
 * `claim`: the claim's text; when given, a computed change must also go the claim's way (rose/fell)
 * and come from the column of the comparison basis it states (YoY/QoQ).
 */
export function checkFigure(
  figure: string,
  text: string,
  siblings: readonly string[] = [],
  claim?: string,
): FigureCheck {
  const dates = datePatterns(figure);
  if (dates) {
    return dates.some((p) => has(text, p))
      ? { found: true, note: "" }
      : { found: false, note: `date "${figure}" not found` };
  }

  const numbers = figure.match(/\d[\d,]*(?:\.\d+)?/g) ?? [];
  if (numbers.length === 0) {
    return text.toLowerCase().includes(figure.toLowerCase().trim())
      ? { found: true, note: "" }
      : { found: false, note: `"${figure}" not found` };
  }

  const isPoints = /\b(?:pp|percentage points?|bps|basis points?)\b/i.test(figure);
  const isPercent = !isPoints && /%|per\s?cent/i.test(figure);
  const unit = unitOf(figure);
  const currency = isPercent || isPoints ? null : currencyOf(figure);

  for (const [i, raw] of numbers.entries()) {
    const num = numberPattern(raw);
    const last = i === numbers.length - 1;
    if (isPoints && last) {
      if (!has(text, `${num}\\s*(?:pp|percentage points?|bps|basis points?)`))
        return { found: false, note: `"${figure}" (percentage points) not found` };
      continue;
    }
    if (isPercent && last) {
      if (has(text, `${num}\\s*(?:%|per\\s?cent(?!age))`)) continue;
      const derived = derivedPercent(raw, siblings, text, claim);
      if (derived !== true) return { found: false, note: derived || `"${raw}%" not found` };
      continue;
    }
    if (unit && last) {
      if (amountFound(raw, unit, text, currency)) continue;
      return {
        found: false,
        note: `"${figure}" not found in the same ${currency ? "currency and " : ""}unit or a conversion (to the claim's rounding)`,
      };
    }
    const occurrences = [...text.matchAll(new RegExp(num, "giu"))];
    if (occurrences.length === 0) return { found: false, note: `"${raw}" not found` };
    if (
      currency &&
      last &&
      !occurrences.some((m) => sameCurrency(currency, currencyAt(text, m.index)))
    )
      return { found: false, note: `"${figure}" not found in ${currency}` };
  }
  return { found: true, note: "" };
}

/** Characters around an amount in which its comparison value must appear (same table row). */
const ROW_CHARS = 250;

/**
 * An amount in every unit family, with how far a printed number may be from it and still be the
 * same figure rounded: "₹63.33 crore" (±0.005 crore) is 633.3 million (±0.05), so a filing's
 * "633.27" in "Rs. millions" matches (Quality Power, 31 Oct 2026). The claim's decimals set the
 * tolerance; the number is never looser than that.
 */
export function amountConversions(
  raw: string,
  unit: string,
): { unit: string; value: number; tolerance: number }[] {
  const decimals = raw.split(".")[1]?.length ?? 0;
  const inCrore = Number(raw.replace(/,/g, "")) * UNIT_IN_CRORE[unit]!;
  const toleranceInCrore = (0.5 / 10 ** decimals) * UNIT_IN_CRORE[unit]!;
  return Object.entries(UNIT_IN_CRORE).map(([other, factor]) => ({
    unit: other,
    value: inCrore / factor,
    tolerance: toleranceInCrore / factor + 1e-9,
  }));
}

/** Positions of numbers in `text` within `tolerance` of `value` (commas ignored). */
export function numbersNear(text: string, value: number, tolerance: number): number[] {
  const found: number[] = [];
  for (const m of text.matchAll(/(?<![\d.,])\d[\d,]*(?:\.\d+)?(?!\d)/g)) {
    if (Math.abs(Number(m[0].replace(/,/g, "")) - value) <= tolerance) found.push(m.index);
  }
  return found;
}

/** A claim's currency and a currency written in the text agree (either may be unstated). */
const sameCurrency = (claim: Currency | null, found: Currency | null) =>
  !claim || !found || claim === found;

/**
 * The currencies of the text's unit statements for `unit` ("(Rs. in Crores)" → INR,
 * "Amt in USD millions" → USD, "(in crore)" → null). Empty when the text states no such unit.
 */
function declaredUnitCurrencies(text: string, unit: string): (Currency | null)[] {
  const re = new RegExp(
    `(?:\\bin|₹|\\brs\\.?|\\binr|\\busd|us\\$|\\$)\\s*(?:(?:rs\\.?|₹|inr|usd|us\\$|\\$)\\s*)?(?:${UNIT_WORDS[unit]})(?![\\p{L}])${unit === "lakh" || unit === "thousand" ? NOT_COMPOUND : ""}`,
    "giu",
  );
  return [...text.matchAll(re)].map((m) =>
    currencyOf(text.slice(Math.max(0, m.index - 15), m.index + m[0].length)),
  );
}

/**
 * A bare number that sits in a table row: the next thing after it is another number, a bracket or
 * the end, or the thing before it is a number. "Employees: 1,377 persons" is not a table figure.
 * A bracketed cell ("(50.00)", a negative value in Indian results tables) is read past its brackets.
 */
function inTableRow(text: string, pos: number): boolean {
  const bracketed = /\(\s*$/.test(text.slice(Math.max(0, pos - 2), pos));
  const len = text.slice(pos).match(/^\d[\d,]*(?:\.\d+)?\)?/)?.[0].length ?? 0;
  const next = text.slice(pos + len).match(/^\s*(\S)/)?.[1];
  if (next === undefined || /[\d(\-–|]/.test(next)) return true;
  const prev = text.slice(0, bracketed ? pos - 1 : pos).match(/(\S+)\s*$/)?.[1] ?? "";
  return /[\d)]$/.test(prev);
}

/**
 * Reporters often state a change the filing does not print ("profit up 126%"). It counts only when
 * one of the claim's amounts appears in the text and a number within ROW_CHARS of it gives exactly
 * that change, to the claim's rounding. Kept local so a 600k-character filing can't match by chance.
 * With the claim's text: the change must go the claim's way ("rose" needs the claim's current amount
 * above the comparison value; "from ₹X" marks X as the comparison value), and when the claim states
 * YoY or QoQ the comparison value must sit in the year-earlier / previous-quarter column of the
 * table (from its column dates); with no column dates the basis is not assumed.
 * Returns true, or why not ("" when no comparison value gives the change at all).
 */
function derivedPercent(
  raw: string,
  siblings: readonly string[],
  text: string,
  claim?: string,
): true | string {
  const p = Number(raw.replace(/,/g, ""));
  const decimals = raw.split(".")[1]?.length ?? 0;
  const tolerance = 0.5 / 10 ** decimals;
  const direction = claim ? percentDirection(claim, raw) : null;
  const basis = claim ? comparisonBasis(claim) : null;
  const columns = basis ? columnDates(text) : [];
  let why = "";
  for (const sibling of siblings) {
    const unit = unitOf(sibling);
    const amount = sibling.match(/\d[\d,]*(?:\.\d+)?/)?.[0];
    if (!unit || !amount) continue;
    const isBase = claim ? isComparisonValue(claim, amount) : false;
    for (const v of amountConversions(amount, unit)) {
      for (const pos of numbersNear(text, v.value, v.tolerance)) {
        const here = numberAt(text, pos);
        const row = Math.max(0, pos - ROW_CHARS);
        for (const m of text.slice(row, pos + ROW_CHARS).matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
          const other = Number(m[0].replace(/,/g, ""));
          if (!(other > 0) || other === here) continue;
          const [current, previous] = isBase ? [other, here] : [here, other];
          const change = (current / previous - 1) * 100;
          if (Math.abs(Math.abs(change) - p) > tolerance) continue;
          if (direction && (change > 0 ? "up" : "down") !== direction) {
            why = `"${raw}%": the official figures show a ${change > 0 ? "rise" : "fall"}, not a ${direction === "up" ? "rise" : "fall"}`;
            continue;
          }
          if (basis) {
            const found = columnBasis(
              text,
              columns,
              isBase ? row + m.index : pos,
              isBase ? pos : row + m.index,
            );
            if (found !== basis) {
              why =
                found === null
                  ? `"${raw}%" computes from the official figures, but the text does not show which period the comparison value is for, so the ${basis.toUpperCase()} basis is not confirmed`
                  : `"${raw}%" is the ${found.toUpperCase()} change in the official figures, not ${basis.toUpperCase()}`;
              continue;
            }
          }
          return true;
        }
      }
    }
  }
  return why;
}

const numberAt = (text: string, pos: number) =>
  Number(
    text
      .slice(pos)
      .match(/\d[\d,]*(?:\.\d+)?/)![0]
      .replace(/,/g, ""),
  );

/**
 * The amount next to its unit word in any unit family ("1,377 crore", "Rs 13,770 mn"), or as a
 * bare number in a text that declares that unit (filing tables state it once in the header);
 * rounding to the claim's precision allowed either way.
 */
function amountFound(raw: string, unit: string, text: string, currency: Currency | null): boolean {
  for (const v of amountConversions(raw, unit)) {
    // Only occurrences whose written currency (if any) is the claim's: "$100 million" ≠ "Rs 100 million".
    const near = numbersNear(text, v.value, v.tolerance).filter((pos) =>
      sameCurrency(currency, currencyAt(text, pos)),
    );
    if (near.length === 0) continue;
    const simple = v.unit === "lakh" || v.unit === "thousand" ? NOT_COMPOUND : "";
    const unitAfter = new RegExp(
      `^[\\d,.]+\\s*(?:${UNIT_WORDS[v.unit]})(?![\\p{L}])${simple}`,
      "iu",
    );
    if (near.some((pos) => unitAfter.test(text.slice(pos, pos + 40)))) return true;
    // A bare number counts only in a table row of a text that states this unit in the claim's currency.
    const declared = declaredUnitCurrencies(text, v.unit);
    if (
      declared.some((c) => sameCurrency(currency, c)) &&
      near.some((pos) => inTableRow(text, pos))
    )
      return true;
  }
  return false;
}

/** Deal stage words, strongest first. Boilerplate ("signed", "approval") alone is not a stage. */
const STAGES: [string, RegExp][] = [
  ["cancelled", /\b(?:cancel+ed|terminated|withdrawn|called off)\b/i],
  [
    "completed",
    /\b(?:completed|completion of|consummated|closed the (?:acquisition|deal|transaction))\b/i,
  ],
  [
    "approved",
    /\b(?:approved|sanctioned|(?:accorded|granted|received)\s+(?:its\s+|the\s+)?(?:\w+\s+)?approval)\b/i,
  ],
  [
    "announced",
    /\b(?:announced?|entered into|(?:signed|executed)\s+(?:an?|the)\s+(?:[\w-]+\s+){0,3}(?:agreement|deal|mou|memorandum|term sheet|contract))\b/i,
  ],
  ["proposed", /\b(?:proposed?|proposal|exploring|considering|in talks|evaluat(?:e|ing))\b/i],
];

/** Words that make a stage word mean the opposite or the future ("not yet approved", "to be completed"). */
const NEGATED_BEFORE =
  /\b(?:not|no|never|yet to|pending|awaiting|subject to|expected to|likely to|set to|proposes? to|plans? to|intends? to|seeks? to|to be|will(?: be)?|would(?: be)?|may(?: be)?|could(?: be)?|shall(?: be)?)\s+(?:[\w-]+\s+){0,2}$/i;
const NEGATED_AFTER =
  /^[^\w.]*(?:(?:is|was|are|has|have|remains?)\s+)?(?:not|pending|awaited|yet to)\b/i;

/** Does the official text state the claim's deal stage as a fact? "not_applicable" always passes. */
export function stageSupported(stage: string, text: string): FigureCheck {
  if (stage === "not_applicable") return { found: true, note: "" };
  const pattern = STAGES.find(([s]) => s === stage)?.[1];
  if (!pattern) return { found: true, note: "" };
  for (const m of text.matchAll(new RegExp(pattern.source, "gi"))) {
    const before = text.slice(Math.max(0, m.index - 40), m.index);
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 25);
    if (!NEGATED_BEFORE.test(before) && !NEGATED_AFTER.test(after))
      return { found: true, note: "" };
  }
  return {
    found: false,
    note: `the deal stage "${stage}" is not stated as a fact in the official text`,
  };
}

/* ---------- Periods: quarters, half-years, nine months, financial years ---------- */

type PeriodKind = "quarter" | "half" | "nine" | "year";
type Period = { kind: PeriodKind; end: number }; // end: year * 12 + month (0-based)

const KIND_WORDS: [PeriodKind, string][] = [
  ["nine", "nine months|9 months"],
  ["half", "half[- ]year|six months|6 months"],
  ["quarter", "quarter|three months|3 months"],
  ["year", "year"],
];
const KINDS = KIND_WORDS.map(([, w]) => w).join("|");
const KIND_NAMES: Record<PeriodKind, string> = {
  quarter: "quarter",
  half: "half-year",
  nine: "nine months",
  year: "full year",
};

/** A date as Indian filings write it: 30.09.2026, 30-09-26, 30-Sep-26, 30th September, 2026, September 30, 2026. */
const DATE = `(?:\\d{1,2}[./-]\\d{1,2}[./-](?:\\d{4}|\\d{2})(?!\\d)|\\d{1,2}(?:st|nd|rd|th)?[\\s-]+(?:${MONTH_RE})\\.?[\\s,-]+(?:\\d{4}|\\d{2})(?!\\d)|\\b(?:${MONTH_RE})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4})`;

/** year * 12 + month of a date matched by DATE; numeric dates are day first (Indian filings). */
function monthOf(date: string): number | null {
  const year = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));
  const num = date.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/);
  if (num) {
    const month = Number(num[2]) - 1;
    return month >= 0 && month < 12 ? year(num[3]!) * 12 + month : null;
  }
  const name = date.toLowerCase().match(new RegExp(MONTH_RE))?.[0];
  const y = date.match(/(\d{4}|\d{2})\s*$/)?.[1];
  if (!name || !y) return null;
  return year(y) * 12 + MONTHS.findIndex((m) => name.startsWith(m.slice(0, 3)));
}

/**
 * The periods a text states: "quarter ended 30.09.2026", "quarter and half year ended September
 * 30, 2026", and a header's further column dates ("Quarter ended 30.09.2026 30.06.2026 30.09.2025").
 */
function periodStatements(text: string): Period[] {
  const out: Period[] = [];
  const re = new RegExp(
    `\\b((?:${KINDS})(?:\\s*(?:,|and|&)\\s*(?:the\\s+)?(?:${KINDS}))*)\\s+ended\\s+(?:on\\s+)?(${DATE})`,
    "giu",
  );
  for (const m of text.matchAll(re)) {
    const kinds = KIND_WORDS.filter(([, w]) => new RegExp(`\\b(?:${w})\\b`, "i").test(m[1]!))
      // "year" also matches inside "half year"; count it only when it stands alone.
      .filter(([k]) => k !== "year" || /(?<!half[- ])\byear\b/i.test(m[1]!))
      .map(([k]) => k);
    // Further dates of the same header, until another label ("Half year ended …").
    const dates = [m[2]!];
    let rest = text.slice(m.index + m[0].length);
    for (let next; (next = rest.match(new RegExp(`^[\\s|,;:()A-Za-z]{0,25}?(${DATE})`, "iu")));) {
      if (/ended|month|quarter|year/i.test(next[0].slice(0, next[0].length - next[1]!.length)))
        break;
      dates.push(next[1]!);
      rest = rest.slice(next[0].length);
    }
    for (const kind of kinds)
      for (const d of dates) {
        const end = monthOf(d);
        if (end !== null) out.push({ kind, end });
      }
  }
  return out;
}

/** The period a claim is about: Q2 FY27, H1 FY27, 9M FY27, FY27, or "quarter ended 30 September 2026". */
function claimedPeriod(claim: string): Period | null {
  const fy = (y: string) => Number(y.length === 2 ? `20${y}` : y);
  // Indian fiscal year FY27 = April 2026 – March 2027.
  const q = claim.match(/\bQ([1-4])\s*-?\s*FY\s*'?(\d{2}|\d{4})\b/i);
  if (q) return { kind: "quarter", end: (fy(q[2]!) - 1) * 12 + 2 + 3 * Number(q[1]) };
  const h = claim.match(/\bH([12])\s*-?\s*FY\s*'?(\d{2}|\d{4})\b/i);
  if (h) return { kind: "half", end: (fy(h[2]!) - 1) * 12 + 2 + 6 * Number(h[1]) };
  const nine = claim.match(/\b(?:9M|nine months|9 months)\s*-?\s*FY\s*'?(\d{2}|\d{4})\b/i);
  if (nine) return { kind: "nine", end: (fy(nine[1]!) - 1) * 12 + 11 };
  const stated = periodStatements(claim)[0];
  if (stated) return stated;
  const year = claim.match(/(?<![\w-])FY\s*'?(\d{2}|\d{4})\b/i);
  if (year) return { kind: "year", end: fy(year[1]!) * 12 + 2 };
  return null;
}

/**
 * Reporting basis and period: a claim about "standalone" figures can't be confirmed by a text that
 * is only consolidated (and vice versa); a claim about a period (Q2 FY27, H1 FY27, 9M FY27, FY27)
 * can't be confirmed by a text whose periods of that kind are all different ones, nor by a text
 * that states periods but never one of the claim's kind (a half-year text for a quarter claim).
 * Silent when the text states no period. Never a contradiction: another period's figures neither
 * confirm nor refute the claim.
 */
export function basisAndPeriod(claim: string, text: string): FigureCheck {
  const notes: string[] = [];
  const has = (w: string) => new RegExp(`\\b${w}\\b`, "i").test(text);
  const basis = /\bstandalone\b/i.test(claim)
    ? "standalone"
    : /\bconsolidated\b/i.test(claim)
      ? "consolidated"
      : null;
  if (basis) {
    const other = basis === "standalone" ? "consolidated" : "standalone";
    if (has(other) && !has(basis))
      notes.push(`the official text is ${other}, the claim is ${basis}`);
  }
  const period = claimedPeriod(claim);
  if (period) {
    const stated = periodStatements(text);
    const sameKind = stated.filter((p) => p.kind === period.kind);
    const name = KIND_NAMES[period.kind];
    if (sameKind.length > 0 && !sameKind.some((p) => p.end === period.end))
      notes.push(`the official text covers a different ${name} than the claim`);
    else if (
      stated.length > 0 &&
      sameKind.length === 0 &&
      // Stacked headers ("Quarter ended | Half year ended | 30.09.2026 …") name a kind without a date.
      !new RegExp(
        `(?<!half[- ])\\b(?:${KIND_WORDS.find(([k]) => k === period.kind)![1]})\\s+ended\\b`,
        "i",
      ).test(text)
    )
      notes.push(`the official text states other periods, not the ${name} the claim is about`);
  }
  return { found: notes.length === 0, note: notes.join("; ") };
}

/* ---------- Table columns ---------- */

/**
 * The column dates of the first results table header in `text` (at least 3 dates close together,
 * e.g. "Quarter ended 30.09.2026 30.06.2026 30.09.2025 Half year ended 30.09.2026 30.09.2025"), in
 * column order, with the header's text. Null when the text has none.
 */
export function columnHeader(text: string): { text: string; dates: number[] } | null {
  const found = [...text.matchAll(new RegExp(DATE, "giu"))];
  for (let i = 0; i < found.length; i++) {
    let j = i;
    while (
      j + 1 < found.length &&
      found[j + 1]!.index - (found[j]!.index + found[j]![0].length) <= 40
    )
      j++;
    if (j - i >= 2) {
      const cluster = found.slice(i, j + 1);
      const dates = cluster.map((m) => monthOf(m[0]));
      if (dates.some((d) => d === null)) continue;
      const from = Math.max(0, cluster[0]!.index - 60);
      const to = cluster.at(-1)!.index + cluster.at(-1)![0].length;
      return { text: text.slice(from, to).trim(), dates: dates as number[] };
    }
    i = j;
  }
  return null;
}

const columnDates = (text: string) => columnHeader(text)?.dates ?? [];

/** Positions of the numeric cells of the table row around `pos` (labels and "(5+6)" end a row). */
function rowCells(text: string, pos: number): number[] {
  const from = Math.max(0, pos - ROW_CHARS);
  const tokens = [...text.slice(from, pos + ROW_CHARS).matchAll(/\S+/g)].map((m) => ({
    start: from + m.index,
    token: m[0],
  }));
  const cell = (t: string) => /^\(?[-−]?\d[\d,]*(?:\.\d+)?\)?$/.test(t);
  const at = tokens.findIndex((t) => t.start <= pos && pos < t.start + t.token.length);
  if (at < 0 || !cell(tokens[at]!.token)) return [];
  let a = at;
  let b = at;
  while (a > 0 && cell(tokens[a - 1]!.token)) a--;
  while (b + 1 < tokens.length && cell(tokens[b + 1]!.token)) b++;
  return tokens.slice(a, b + 1).map((t) => t.start + t.token.search(/\d/));
}

/**
 * Comparison basis between two cells of one table row: "yoy" when the comparison value's column
 * ends 12 months before the current value's, "qoq" when 3 months; null when the row's cells can't
 * be tied to the header's column dates (different counts) or the gap is something else.
 */
function columnBasis(
  text: string,
  columns: readonly number[],
  currentPos: number,
  previousPos: number,
): "yoy" | "qoq" | null {
  const cells = rowCells(text, currentPos);
  if (columns.length < 2 || cells.length !== columns.length) return null;
  const cur = cells.indexOf(currentPos);
  const prev = cells.indexOf(previousPos);
  if (cur < 0 || prev < 0) return null;
  const gap = columns[cur]! - columns[prev]!;
  return gap === 12 ? "yoy" : gap === 3 ? "qoq" : null;
}

/* ---------- Direction, comparison basis, profit or loss ---------- */

const UP =
  "rose|rise|rises|risen|rising|up(?!\\s+to\\b)|increase|increased|increases|increasing|grew|grow|grows|grown|growth|jump|jumps|jumped|surge|surged|surges|climb|climbed|climbs|higher|improve|improved|improves|soar|soared|soars|expand|expanded|expands|expansion|doubled";
const DOWN =
  "fell|fall|falls|fallen|falling|down|decrease|decreased|decreases|decreasing|decline|declined|declines|declining|drop|dropped|drops|slump|slumped|slumps|plunge|plunged|plunges|lower|shrank|shrink|shrinks|shrunk|contract|contracted|contracts|contraction|dip|dipped|dips|slid|slide|slides|tumble|tumbled|tumbles|halved|degrowth";
const DIRECTION = new RegExp(`\\b(?:(${UP})|(${DOWN}))\\b`, "gi");
const NEGATION = /\b(?:not|no|never|neither|nor)\s+(?:\w+\s+)?$|n't\s+(?:\w+\s+)?$/i;

/** Where a percent `raw` is written in `text` (number followed by % / per cent). */
function percentsAt(text: string, raw: string): { start: number; end: number }[] {
  return [
    ...text.matchAll(new RegExp(`${numberPattern(raw)}\\s*(?:%|per\\s?cent(?!age))`, "giu")),
  ].map((m) => ({ start: m.index, end: m.index + m[0].length }));
}

/**
 * Which way a figure at [start, end) moves in its own clause: a minus sign or brackets, else the
 * nearest direction word before it ("rose 25%"), else the first one after it ("a 25% increase").
 * Negated words ("did not decline") don't count. Null when the clause doesn't say.
 */
function directionAt(text: string, start: number, end: number): "up" | "down" | null {
  if (/[-−(]\s*$/.test(text.slice(Math.max(0, start - 2), start))) return "down";
  const clause = (s: string) => s.split(/[;:]\s|\.\s+(?=[A-Z])|,\s+(?:while|whereas|but|and)\b/i);
  const before = clause(text.slice(Math.max(0, start - 50), start)).at(-1)!;
  const after = clause(text.slice(end, end + 30))[0]!;
  const words = (s: string, base: number) =>
    [...s.matchAll(DIRECTION)]
      .filter((m) => !NEGATION.test(text.slice(Math.max(0, base + m.index - 20), base + m.index)))
      .map((m) => (m[1] ? "up" : "down") as "up" | "down");
  const beforeBase = start - before.length;
  return words(before, beforeBase).at(-1) ?? words(after, end)[0] ?? null;
}

/** The direction the claim gives the percent `raw` ("rose 25%", "a 25% decline"); null if unstated. */
export function percentDirection(claim: string, raw: string): "up" | "down" | null {
  const at = percentsAt(claim, raw)[0];
  return at ? directionAt(claim, at.start, at.end) : null;
}

const YOY =
  /\b(?:y-?o-?y|year[- ]on[- ]year|year[- ]over[- ]year|from a year (?:ago|earlier)|(?:same|corresponding) (?:quarter|period|half|month)s? (?:of |in )?(?:the )?(?:last|previous|preceding|prior) (?:year|fiscal)|over last year)\b/i;
const QOQ =
  /\b(?:q-?o-?q|quarter[- ]on[- ]quarter|quarter[- ]over[- ]quarter|sequential(?:ly)?|(?:from|over|versus|vs\.?|compared (?:with|to)) (?:the )?(?:previous|preceding|last|prior|june|march|september|december) quarter)\b/i;

/** The comparison basis a text states (YoY or QoQ); null when it states neither or both. */
export function comparisonBasis(s: string): "yoy" | "qoq" | null {
  const yoy = YOY.test(s);
  const qoq = QOQ.test(s);
  return yoy === qoq ? null : yoy ? "yoy" : "qoq";
}

/** Is `amount` the comparison value in the claim ("from Rs 3,673 crore", "against ₹90 crore")? */
function isComparisonValue(claim: string, amount: string): boolean {
  const at = claim.search(new RegExp(numberPattern(amount)));
  return (
    at > 0 &&
    /\b(?:from|against|compared (?:with|to)|versus|vs\.?|over)\s*(?:a\s+|an\s+)?(?:(?:us\$|[$₹€£¥]|rs\.?|inr|usd)\s*)?$/i.test(
      claim.slice(Math.max(0, at - 30), at),
    )
  );
}

const PL_LABEL =
  /profit\s*\/\s*\(?\s*loss\s*\)?|\(?\s*loss\s*\)?\s*\/\s*profit|profit\s*\(\s*loss\s*\)|\b(?:net\s+)?loss(?:es)?\b|\bprofit\b|\bpat\b/gi;
/** A row boundary between a label and a number: a value followed by the next row's label. */
const ROW_BREAK = /\d[.)]?\s+\(?[A-Za-z]{3,}/;

/**
 * Profit or loss for the amount at `pos`: the nearest profit/loss label in its own row or phrase
 * ("net loss of Rs 50 crore", "Profit/(loss) after tax (50.00)"). In a profit or mixed
 * "Profit/(loss)" row a bracketed or minus value is a loss. Null when no such label applies.
 */
function profitOrLoss(text: string, pos: number): "profit" | "loss" | null {
  const from = Math.max(0, pos - 150);
  const labels = [...text.slice(from, pos).matchAll(PL_LABEL)];
  const label = labels.at(-1);
  if (!label) return null;
  if (ROW_BREAK.test(text.slice(from + label.index + label[0].length, pos))) return null;
  const negative = /[-−(]\s*$/.test(text.slice(Math.max(0, pos - 2), pos));
  const word = label[0].toLowerCase();
  if (/\//.test(word) || /profit\s*\(/.test(word)) return negative ? "loss" : "profit"; // "Profit/(loss)": the sign decides
  if (/loss/.test(word)) return "loss";
  return negative ? "loss" : "profit";
}

/**
 * Contradictions the official text states outright about the claim's movement:
 * - a percent the claim gives a direction ("rose 12%") written in the text only with the opposite
 *   direction ("declined 12%", "-12%");
 * - a percent the claim gives a comparison basis (YoY) written in the text only with the other
 *   basis ("12% q-o-q");
 * - an amount the claim calls a profit (loss) found in the text only as a loss (profit).
 * Every occurrence must say the opposite; one that agrees, or doesn't say, leaves the claim to the
 * other checks (not contradicted). Found when nothing is contradicted.
 */
export function movementCheck(
  claim: string,
  figures: readonly string[],
  text: string,
): FigureCheck {
  const notes: string[] = [];
  const basis = comparisonBasis(claim);
  for (const f of figures) {
    const raw = f.match(/\d[\d,]*(?:\.\d+)?/)?.[0];
    if (!raw) continue;
    if (/%|per\s?cent/i.test(f) && !/\b(?:pp|percentage points?|bps|basis points?)\b/i.test(f)) {
      const occurrences = percentsAt(text, raw);
      if (occurrences.length === 0) continue;
      const direction = percentDirection(claim, raw);
      if (direction) {
        const said = occurrences.map((o) => directionAt(text, o.start, o.end));
        if (said.every((d) => d !== null && d !== direction))
          notes.push(
            `the official text says ${raw}% ${direction === "up" ? "lower" : "higher"}, the claim says ${direction === "up" ? "higher" : "lower"}`,
          );
      }
      if (basis) {
        const said = occurrences.map((o) =>
          comparisonBasis(text.slice(Math.max(0, o.start - 60), o.end + 40)),
        );
        if (said.every((b) => b !== null && b !== basis))
          notes.push(
            `the official text gives ${raw}% as ${basis === "yoy" ? "QoQ" : "YoY"}, the claim as ${basis.toUpperCase()}`,
          );
      }
      continue;
    }
    const unit = unitOf(f);
    if (!unit) continue;
    const at = claim.search(new RegExp(numberPattern(raw)));
    const claimed = at < 0 ? null : profitOrLoss(claim, at);
    if (!claimed) continue;
    const currency = currencyOf(f);
    const said = amountConversions(raw, unit).flatMap((v) =>
      numbersNear(text, v.value, v.tolerance)
        .filter((pos) => sameCurrency(currency, currencyAt(text, pos)))
        .map((pos) => profitOrLoss(text, pos)),
    );
    if (said.length > 0 && said.every((x) => x !== null && x !== claimed))
      notes.push(
        `the official text reports ${f} as a ${claimed === "profit" ? "loss" : "profit"}, not a ${claimed}`,
      );
  }
  return notes.length > 0
    ? { found: false, note: notes.join("; "), contradicts: true }
    : { found: true, note: "" };
}

/** Year-month a URL path or date string points to, e.g. ".../nov-2018/..." → 2018-11. */
export function dateHint(url: string, publishedAt: string | null, text = ""): Date | null {
  if (publishedAt) {
    const d = new Date(publishedAt);
    if (!Number.isNaN(d.getTime())) return d;
  }
  const monthIndex = (name: string) => MONTHS.findIndex((x) => name.startsWith(x.slice(0, 3)));
  const m = url.toLowerCase().match(new RegExp(`/(${MONTH_RE})-(20\\d{2})/`));
  if (m) return new Date(Date.UTC(Number(m[2]), monthIndex(m[1]!), 1));
  // NSE filing names carry the filing time: SYMBOL_DDMMYYYYhhmmss_….pdf
  const nse = url.match(/_(\d{2})(\d{2})(20\d{2})\d{6}_/);
  if (nse) return new Date(Date.UTC(Number(nse[3]), Number(nse[2]) - 1, Number(nse[1])));
  // A filing's letter date in its opening lines: "7th November 2025" or "November 7, 2025".
  const head = text.slice(0, 600).toLowerCase();
  const dmy = head.match(
    new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH_RE})\\.?,?\\s+(20\\d{2})\\b`),
  );
  if (dmy) return new Date(Date.UTC(Number(dmy[3]), monthIndex(dmy[2]!), Number(dmy[1])));
  const mdy = head.match(
    new RegExp(`\\b(${MONTH_RE})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(20\\d{2})\\b`),
  );
  if (mdy) return new Date(Date.UTC(Number(mdy[3]), monthIndex(mdy[1]!), Number(mdy[2])));
  return null;
}

/** A claim that a company won/bagged/received an order or contract. */
const ORDER_CLAIM =
  /\b(?:bag(?:s|ged)?|wins?|won|secur(?:es|ed)|receiv(?:es|ed)|gets?|got|bagging|winning|securing|receiving)\b[^.]{0,60}?\b(?:orders?|contracts?)\b|\b(?:orders?|contracts?)\s+(?:worth|valued at|of\s+(?:rs\.?|₹|inr|\$|usd))/i;
/** Wording for a stage before a firm order: a letter of intent, or being the lowest bidder. */
const PRE_ORDER =
  /\bletters?\s+of\s+intent\b|\bLoIs?\b|\bL-?1\s+bidder\b|\blowest\s+(?:bidder|bid)\b|\bemerged\s+as\s+(?:the\s+)?L-?1\b/i;
/** Wording for a firm order or contract (a letter of award counts: it awards the work). */
const FIRM_ORDER =
  /\b(?:purchase|work|firm|supply|service|export)\s+orders?\b|\bletters?\s+of\s+award\b|\bLoAs?\b|\b(?:contract|agreement)\s+(?:has\s+been\s+|was\s+)?(?:signed|executed|awarded)\b|\bawarded\b|\breceived\s+(?:an?\s+)?orders?\b/i;

/** Does the claim assert a won order or contract? */
export const claimsOrder = (claim: string) => ORDER_CLAIM.test(claim);

/**
 * Order vs letter of intent: a claim that a company won an order is not confirmed by an official
 * text that only describes a letter of intent or lowest-bidder (L1) status without firm-order
 * wording. Never a contradiction: the order may still follow.
 */
export function orderFirmness(claim: string, text: string): FigureCheck {
  if (!claimsOrder(claim)) return { found: true, note: "" };
  if (PRE_ORDER.test(text) && !FIRM_ORDER.test(text))
    return {
      found: false,
      note: "the official source describes a letter of intent or lowest-bidder (L1) status, not a confirmed order",
    };
  return { found: true, note: "" };
}

/** Amounts and percentages written in a claim (with any currency in front). */
export const CLAIM_AMOUNT =
  /(?<![\p{L}\d.,])(?:(?:us\$|[$₹€£¥]|rs\.?|inr|usd)\s*)?\d[\d,]*(?:\.\d+)?\s*(?:%|per\s?cent(?!age)|(?:lakhs?|lacs?)\s*(?:crores?|cr\.?)|thousand\s*crores?|crores?|cr\b\.?|lakhs?|lacs?|millions?|mn\b|billions?|bn\b|trillions?|tn\b)/giu;
