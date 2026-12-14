/**
 * Where a failed check's problem is in the article, so the editor can jump to it and highlight it.
 * Pure functions (browser and tests). Uses the check's `items` (the exact text that failed), or its
 * note for checks saved before items existed. Positions are in the current text, so an edit since
 * the last save moves them with it, and a problem already edited away is simply not found.
 */
import {
  DRAFT_LIMITS,
  faqCount,
  seoTitleFollowsHeadline,
  takeawayCount,
} from "@/features/research/draft-limits";
import type { DraftCheck } from "@/features/research/types";
import type { ArticleFields } from "./types";

export type IssueField = "headline" | "summary" | "body" | "seoTitle" | "seoDescription";

/** One place to show: `start`–`end` in a field (equal for a spot to add text, e.g. the body's end). */
export type IssueSpot = { field: IssueField; start: number; end: number };

const ORDER: readonly IssueField[] = ["headline", "summary", "body", "seoTitle", "seoDescription"];

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The quoted parts of a note (`Copied 12+ words: "a b c"`). */
const quoted = (note: string) => [...note.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);

/** The check's failing text: its items, else read back from the note. */
function itemsOf(check: DraftCheck): string[] {
  if (check.items?.length) return check.items;
  if (check.check === "figures") {
    const list = check.note.split(": ").slice(1).join(": ");
    return list ? list.split(", ").filter(Boolean) : [];
  }
  return quoted(check.note);
}

/** Every match of `re` in the fields, in reading order. */
function matchAll(fields: ArticleFields, re: RegExp, only = ORDER): IssueSpot[] {
  return only.flatMap((field) =>
    [...fields[field].matchAll(re)].map((m) => ({
      field,
      start: m.index,
      end: m.index + m[0].length,
    })),
  );
}

/** A figure as the figures check reads it: not part of a longer number. */
const figureRe = (figure: string) =>
  new RegExp(`(?<![\\p{N}.,])${escape(figure)}(?![\\p{N}]|[.,]\\p{N})`, "gu");

/** A word or phrase on word boundaries, any case. */
const wordRe = (word: string) =>
  new RegExp(`(?<![\\p{L}\\p{N}])${escape(word)}(?![\\p{L}\\p{N}])`, "giu");

/**
 * The words of `run` (lower case, punctuation dropped: how the copy check compares) in a field:
 * from the first word's start to the last word's end, punctuation and capitals as written.
 */
function wordRun(fields: ArticleFields, run: string): IssueSpot[] {
  const want = run.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  if (want.length === 0) return [];
  const out: IssueSpot[] = [];
  for (const field of ORDER) {
    const tokens = [...fields[field].matchAll(/[\p{L}\p{N}]+/gu)];
    for (let i = 0; i + want.length <= tokens.length; i++)
      if (want.every((w, j) => tokens[i + j]![0].toLowerCase() === w))
        out.push({
          field,
          start: tokens[i]!.index,
          end: tokens[i + want.length - 1]!.index + tokens[i + want.length - 1]![0].length,
        });
  }
  return out;
}

/**
 * A sentence in the summary or body. A note cuts sentences at 120 characters, so a shortened one is
 * found by its start and runs to the sentence's end.
 */
function sentence(fields: ArticleFields, text: string): IssueSpot[] {
  for (const field of ["summary", "body"] as const) {
    const value = fields[field];
    const at = value.indexOf(text);
    if (at < 0) continue;
    let end = at + text.length;
    if (text.length >= 120) {
      const rest = value.slice(end).search(/[.!?](?=\s|$)|\n/);
      end = rest < 0 ? value.length : end + rest + (/[.!?]/.test(value[end + rest]!) ? 1 : 0);
    }
    return [{ field, start: at, end }];
  }
  return [];
}

/** Where the field lengths are off: the part of a title past its limit, the summary, the body. */
function lengthSpots(fields: ArticleFields): IssueSpot[] {
  const L = DRAFT_LIMITS;
  const out: IssueSpot[] = [];
  const over = (field: IssueField, max: number) => {
    if (fields[field].length > max) out.push({ field, start: max, end: fields[field].length });
  };
  over("headline", L.headline);
  const sentences = fields.summary
    .split(/(?<=[.!?])\s+(?=[A-Z"'“‘])/)
    .filter((x) => x.trim()).length;
  if (sentences > L.summarySentencesMax)
    out.push({ field: "summary", start: 0, end: fields.summary.length });
  const body = fields.body;
  const words = (body.match(/[\p{L}\p{N}]+/gu) ?? []).length;
  // The FAQs or Key takeaways heading when its count is off: the questions or bullets go under it.
  const section = (count: number, need: number, heading: RegExp) => {
    if (count === need) return false;
    const at = heading.exec(body);
    out.push(
      at
        ? { field: "body", start: at.index, end: at.index + at[0].length }
        : { field: "body", start: body.length, end: body.length },
    );
    return true;
  };
  if (section(faqCount(body), L.faqs, /^##\s+FAQs?\b.*$/im)) {
    // located
  } else if (section(takeawayCount(body), L.takeaways, /^##\s+Key takeaways?\b.*$/im)) {
    // located
  } else if (words < L.bodyWordsMin || words > L.bodyWordsMax) {
    out.push({ field: "body", start: body.length, end: body.length });
  }
  over("seoTitle", L.seoTitle);
  if (!seoTitleFollowsHeadline(fields.headline, fields.seoTitle))
    out.push({ field: "seoTitle", start: 0, end: fields.seoTitle.length });
  over("seoDescription", L.seoDescription);
  return out;
}

/** The places in the article a failed check points at, in reading order, without duplicates. */
export function locateIssue(check: DraftCheck, fields: ArticleFields): IssueSpot[] {
  if (check.passed) return [];
  const items = itemsOf(check);
  let spots: IssueSpot[];
  switch (check.check) {
    case "figures":
      spots = items.flatMap((f) => matchAll(fields, figureRe(f)));
      break;
    case "no_advice":
    case "no_hype":
      spots = items.flatMap((w) => matchAll(fields, wordRe(w)));
      break;
    case "no_copying":
      spots = items.flatMap((run) => wordRun(fields, run));
      break;
    case "traceable":
    case "attributed":
      spots = items.flatMap((s) => sentence(fields, s));
      break;
    case "lengths":
      spots = lengthSpots(fields);
      break;
    default:
      spots = [];
  }
  const seen = new Set<string>();
  return spots
    .filter((s) => {
      const key = `${s.field}:${s.start}:${s.end}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => ORDER.indexOf(a.field) - ORDER.indexOf(b.field) || a.start - b.start);
}
