import { bodyFormatProblems } from "./body-format";
import { checkFigure } from "./figures";
import type { DraftCheck } from "./types";

import { DRAFT_LIMITS, faqCount, seoTitleFollowsHeadline, takeawayCount } from "./draft-limits";

export { DRAFT_LIMITS };

/** A shared run of this many consecutive words counts as copying. */
const COPY_WORDS = 12;

/** Investment-advice language (an editor must remove it before publishing). */
// "buy-back" and "sell-off" are news words, not advice.
const ADVICE =
  /\b(?:buy(?![- ]?backs?\b)|sell(?![- ]?offs?\b)|target price|price target|should invest|must invest|multibaggers?|guaranteed returns?|accumulate|book profits?|stop[- ]loss|top picks?|add to (?:your )?portfolio)\b/i;

/**
 * Superlatives that are claims of fact ("record profit", "biggest deal"): allowed only when the
 * claims or evidence use the same word.
 */
const HYPE =
  /\b(?:record(?:[- ](?:high|low|breaking))?|all[- ]time[- ](?:high|low)|highest[- ]ever|lowest[- ]ever|best[- ]ever|first[- ]ever|biggest|largest|historic|unprecedented|landmark)\b/gi;

/** Hype words in `text` that `allowed` (claims and evidence) doesn't contain. */
export function unsupportedHype(text: string, allowed: string): string[] {
  const lower = allowed.toLowerCase();
  const found = [...text.matchAll(HYPE)].map((m) => m[0].toLowerCase());
  return [...new Set(found)].filter((w) => {
    const head = w.split(/[- ]/)[0]!; // "record-high" is backed by "record"
    return !new RegExp(`\\b${head}\\b`).test(lower);
  });
}

/** Numbers as written, with a following %/unit so unit conversions are checked too. */
// Not digits inside a word or name ("5G", "Q3", "FY27", "Web3", "Covid-19", "Nifty50"), and a
// trailing comma is punctuation ("December 3, 2026" → "3" and "2026").
const NUMBER =
  /(?<![\p{L}\d.,]|\p{L}-)\d(?:[\d,]*\d)?(?:\.\d+)?(?:\s*(?:%|per\s?cent(?!age)|(?:lakhs?|lacs?)\s*(?:crores?|cr\b)|thousand\s*crores?|crores?|cr\b|lakhs?|million|billion|trillion|bn\b|mn\b|tn\b))?(?![\p{L}\d])/giu;

export type DraftText = {
  headline: string;
  summary: string;
  body: string;
  seoTitle: string;
  seoDescription: string;
  tags: string[];
  claimIdsUsed: string[];
};

export type CheckContext = {
  /** Verified claim texts + figures + their evidence passages: the only allowed source of facts. */
  allowedText: string;
  /** Claim ids given to the model (K1…Kn). */
  givenIds: readonly string[];
  /** Evidence passages and the original report title(s): text the draft must not copy. */
  copySources: readonly string[];
  /**
   * Figures of partially verified claims (supported by news reports, a snippet or an older
   * document, not confirmed by the official source) and the confirmed text (verified claims and
   * their official passages). A sentence stating such a figure, when the confirmed text doesn't
   * have it, must attribute it ("according to reports"): it isn't an official fact.
   */
  attribution?: { figures: readonly string[]; confirmedText: string };
};

/** Words that attribute a statement to someone instead of stating it as fact. */
const ATTRIBUTION =
  /\b(?:according to|reportedly|reported|reports?|as per|cited|citing|sources?|said|says|stated|told|claims?|estimates?|estimated|expects?|expected|media)\b/i;

/**
 * Sentences that state a partially verified figure as fact: the figure isn't in the confirmed text
 * and the sentence has no attribution ("according to reports", "reportedly", "X said").
 */
export function unattributedSentences(
  text: string,
  attribution: NonNullable<CheckContext["attribution"]>,
): string[] {
  const figures = attribution.figures.filter(
    (f) => !checkFigure(f, attribution.confirmedText).found,
  );
  if (figures.length === 0) return [];
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter(
      (s) =>
        s.length > 0 &&
        !/^#{1,6}\s/.test(s) &&
        figures.some((f) => checkFigure(f, s).found) &&
        !ATTRIBUTION.test(s),
    );
}

const words = (s: string) => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * What a claim lets an article say: its text and figures, minus the figures the official source did
 * not confirm (`unconfirmedFigures`), so a miscomputed percentage can't pass the figures check.
 */
export function claimFacts(a: {
  claim: string;
  figures: readonly string[];
  unconfirmedFigures?: readonly string[];
}): string {
  const bad = a.unconfirmedFigures ?? [];
  let text = a.claim;
  for (const f of bad) {
    const n = f.match(/\d[\d,]*(?:\.\d+)?/)?.[0];
    if (n)
      text = text.replace(
        new RegExp(`(?<![\\d.,])${n.replace(/\./g, "\\.")}(?![\\d])`, "g"),
        "[unconfirmed]",
      );
  }
  return [text, ...a.figures.filter((f) => !bad.includes(f))].join("\n");
}

/** Words that attribute or connect rather than state a fact; ignored by the traceability check. */
const FILLER = new Set(
  (
    "according reported reportedly reports report media said says stated statement filing exchange company " +
    "official officially source sources also added further while during quarter period year compared " +
    "against which with that this these those their there have from into about after before over under " +
    "will would could should been being were than then when where what"
  ).split(" "),
);
/** Share of a sentence's content words that must appear in the claims or evidence. */
const TRACE_MIN = 0.5;
const contentWords = (s: string) =>
  words(s)
    .filter((w) => w.length >= 4 && !/^\d/.test(w) && !FILLER.has(w))
    .map((w) => w.replace(/(?:ies|es|s)$/, ""));

/** Sentences of `text` whose content words mostly don't appear in `allowed` (possible invented facts). */
export function untraceableSentences(text: string, allowed: string): string[] {
  const known = new Set(contentWords(allowed));
  return text
    .split(/(?<=[.!?])\s+(?=[A-Z"'“‘])|\n+/)
    .map((s) => s.trim())
    .filter((s) => {
      const w = contentWords(s);
      return w.length >= 4 && w.filter((x) => known.has(x)).length / w.length < TRACE_MIN;
    });
}

/** The article's analysis sections (draft prompt): explanation, not reported fact. */
const ANALYSIS_HEADING = /^(?:why it matters|what it means for investors)\b/i;
/**
 * Sections where the draft prompt allows general, well-established explanation when the evidence
 * has none (what an NBFC is, what typically follows, what a term means): their lines without a
 * figure aren't the evidence's by design. A line with a number, or with words of reported news or
 * forecasts (REPORTED), is still traced.
 */
const EXPLAIN_HEADING = /^(?:background|what's next|faqs)\b/i;
/** Words of reported news or forecasts: such a sentence is traced even in those sections. */
const REPORTED =
  /\b(?:analysts?|experts?|economists?|sources?|said|says|told|reported|reports?|expects?|expected|likely|plans?|will|announced?|according)\b/i;

/**
 * The body as the traceability check reads it: Markdown headings ("## Key takeaways", the FAQ
 * questions) are left out, since they restate or ask rather than state facts, and bullet markers
 * are dropped so each takeaway is checked as a sentence. FAQ answers and bullets are still checked.
 */
export function proseForTrace(body: string): string {
  // "Why it matters" and "What it means for investors" explain rather than report: their words
  // aren't the evidence's by design. The figures, advice, hype and copying checks still read them.
  // 15 Dec 2026: tracing Background, What's next and the FAQ answers made Fix with AI delete
  // their general explanations, leaving the sections empty.
  let analysis = false;
  let explain = false;
  return body
    .split("\n")
    .filter((line) => {
      const h2 = /^\s*##\s+(.*)$/.exec(line);
      if (h2 && !/^#/.test(h2[1]!)) {
        analysis = ANALYSIS_HEADING.test(h2[1]!);
        explain = EXPLAIN_HEADING.test(h2[1]!.replace(/[’`]/g, "'"));
      }
      return !analysis && !(explain && !/\d/.test(line) && !REPORTED.test(line));
    })
    .filter((line) => !/^\s*#{1,6}\s/.test(line))
    .map((line) => line.replace(/^\s*(?:[-*]|\d+[.)])\s+/, ""))
    .join("\n");
}

function shingles(s: string): Set<string> {
  const w = words(s);
  const out = new Set<string>();
  for (let i = 0; i + COPY_WORDS <= w.length; i++) out.add(w.slice(i, i + COPY_WORDS).join(" "));
  return out;
}

function sentences(s: string): number {
  // Split on sentence ends, not on decimals ("2.5") or abbreviations like "Rs." followed by a digit.
  return s.split(/(?<=[.!?])\s+(?=[A-Z"'“‘])/).filter((x) => x.trim().length > 0).length;
}

/** Runs every deterministic check on a draft. Application code decides readiness from these. */
export function runDraftChecks(draft: DraftText, ctx: CheckContext): DraftCheck[] {
  const fields = [draft.headline, draft.summary, draft.body, draft.seoTitle, draft.seoDescription];
  const all = fields.join("\n");

  // 1. Figures: every number/date must come from a verified claim or its evidence.
  const invented = [
    ...new Set(
      [...all.matchAll(NUMBER)]
        .map((m) => m[0].trim())
        .filter((n) => !checkFigure(n, ctx.allowedText).found),
    ),
  ];

  // 2. Claim ids: non-empty and only ids that were given.
  const unknown = draft.claimIdsUsed.filter((id) => !ctx.givenIds.includes(id));

  // 3. Copying: no 12-word run shared with any evidence passage or the original title.
  const source = new Set(ctx.copySources.flatMap((s) => [...shingles(s)]));
  const copied = fields.flatMap((f) => [...shingles(f)]).find((g) => source.has(g));

  // 4. Advice language.
  const advice = all.match(ADVICE)?.[0];

  // 4b. Superlatives the evidence doesn't use.
  const hype = unsupportedHype(all, ctx.allowedText);

  // 5. Traceability: sentences that state things the claims and evidence don't contain.
  const untraceable = untraceableSentences(
    [draft.summary, proseForTrace(draft.body)].join("\n"),
    ctx.allowedText,
  );

  // 5b. Partially verified figures are attributed, never stated as official fact.
  const unattributed = ctx.attribution
    ? unattributedSentences([draft.summary, draft.body].join("\n"), ctx.attribution)
    : [];

  // 6. Lengths.
  const L = DRAFT_LIMITS;
  const bodyWords = words(draft.body).length;
  const faqs = faqCount(draft.body);
  const takeaways = takeawayCount(draft.body);
  const length = [
    draft.headline.length > L.headline && `headline ${draft.headline.length}/${L.headline} chars`,
    draft.seoTitle.length > L.seoTitle && `SEO title ${draft.seoTitle.length}/${L.seoTitle} chars`,
    !seoTitleFollowsHeadline(draft.headline, draft.seoTitle) &&
      (draft.headline.length <= L.seoTitle
        ? "SEO title differs from the headline (use the headline itself)"
        : "SEO title isn't the headline shortened (keep the headline's own words)"),
    draft.seoDescription.length > L.seoDescription &&
      `SEO description ${draft.seoDescription.length}/${L.seoDescription} chars`,
    (bodyWords < L.bodyWordsMin || bodyWords > L.bodyWordsMax) &&
      `body ${bodyWords} words (${L.bodyWordsMin}–${L.bodyWordsMax})`,
    sentences(draft.summary) > L.summarySentencesMax &&
      `summary has ${sentences(draft.summary)} sentences (max ${L.summarySentencesMax})`,
    (draft.tags.length < L.tagsMin || draft.tags.length > L.tagsMax) &&
      `${draft.tags.length} tags (${L.tagsMin}–${L.tagsMax})`,
    faqs !== L.faqs && `${faqs} FAQs (${L.faqs} needed)`,
    takeaways !== L.takeaways && `${takeaways} key takeaways (${L.takeaways} needed)`,
    // The one body format lemonn-website renders (body-format.ts).
    ...bodyFormatProblems(draft.body).map((p) => `body format: ${p}`),
  ].filter((x): x is string => typeof x === "string");

  return [
    {
      check: "figures",
      passed: invented.length === 0,
      note: invented.length ? `Not in verified claims or evidence: ${invented.join(", ")}` : "",
      ...(invented.length > 0 && { items: invented }),
    },
    {
      check: "claim_ids",
      passed: draft.claimIdsUsed.length > 0 && unknown.length === 0,
      note:
        draft.claimIdsUsed.length === 0
          ? "No claim ids listed"
          : unknown.length
            ? `Unknown claim ids: ${unknown.join(", ")}`
            : "",
    },
    {
      check: "no_copying",
      passed: !copied,
      note: copied ? `Copied ${COPY_WORDS}+ words: "${copied}"` : "",
      ...(copied ? { items: [copied] } : {}),
    },
    {
      check: "no_advice",
      passed: !advice,
      note: advice ? `Advice language: "${advice}"` : "",
      ...(advice ? { items: [advice] } : {}),
    },
    {
      check: "no_hype",
      passed: hype.length === 0,
      note: hype.length
        ? `Not in the claims or evidence: ${hype.map((w) => `"${w}"`).join(", ")}`
        : "",
      ...(hype.length > 0 && { items: hype }),
    },
    {
      check: "traceable",
      passed: untraceable.length === 0,
      note: untraceable.length
        ? `Not found in the claims or evidence: ${untraceable.map((x) => `"${x.slice(0, 120)}"`).join(" ")}`
        : "",
      ...(untraceable.length > 0 && { items: untraceable }),
    },
    ...(ctx.attribution
      ? [
          {
            check: "attributed" as const,
            passed: unattributed.length === 0,
            note: unattributed.length
              ? `Stated as fact but only partly verified (add "according to reports" or the source): ${unattributed.map((x) => `"${x.slice(0, 120)}"`).join(" ")}`
              : "",
            ...(unattributed.length > 0 && { items: unattributed }),
          },
        ]
      : []),
    { check: "lengths", passed: length.length === 0, note: length.join("; ") },
  ];
}
