/**
 * Fix with AI, the fast path: the sentences the failing checks point at, so the AI rewrites only
 * those (a few seconds) instead of the whole article (up to a minute). Pure functions.
 */
import type { DraftCheck } from "@/features/research/types";
import { locateIssue, type IssueField } from "./locate";
import type { ArticleFields } from "./types";

/** Checks whose problems sit in single sentences; the rest (lengths) need the whole article. */
const SENTENCE_CHECKS: ReadonlySet<DraftCheck["check"]> = new Set([
  "figures",
  "no_copying",
  "no_advice",
  "no_hype",
  "traceable",
  "attributed",
]);
/** More sentences than this: the whole article is rewritten instead. */
const MAX_SENTENCES = 20;

export type SentenceSpan = {
  id: string;
  field: IssueField;
  start: number;
  end: number;
  text: string;
  problems: string[];
};

/** A list item, heading or numbered-line marker at a line's start, kept out of the sentence. */
const LINE_MARKER = /^(#{1,6}\s+|[-*]\s+|\d+\.\s+)/;
/** A sentence end: . ! or ? (and a closing quote or bracket) before a space and a new sentence. */
const BREAK = /[.!?]["'”’)]?\s+(?=["'“‘(₹]?[\p{Lu}\p{N}])/gu;

/** The sentence around `start`–`end` in `text`, within its line and after any list marker. */
export function sentenceAround(text: string, start: number, end: number): [number, number] {
  const lineStart = text.lastIndexOf("\n", Math.max(0, start - 1)) + 1;
  const nl = text.indexOf("\n", end);
  const lineEnd = nl < 0 ? text.length : nl;
  const min = lineStart + (LINE_MARKER.exec(text.slice(lineStart, lineEnd))?.[0].length ?? 0);
  let s = min;
  // One character past `start`, so a break right before the spot sees the sentence it starts.
  for (const m of text.slice(min, Math.max(min, start) + 1).matchAll(BREAK))
    if (min + m.index + m[0].length <= start) s = min + m.index + m[0].length;
  let e = lineEnd;
  for (const m of text.slice(end, lineEnd).matchAll(BREAK)) {
    e = end + m.index + m[0].trimEnd().length;
    break;
  }
  return [s, Math.max(e, end)];
}

/**
 * The sentences to fix for these failing checks, with each one's problems; null when they can't
 * all be fixed sentence by sentence (a lengths problem, a problem not found in the text, too many).
 */
export function sentencesToFix(
  failing: DraftCheck[],
  fields: ArticleFields,
): SentenceSpan[] | null {
  if (failing.length === 0 || failing.some((c) => !SENTENCE_CHECKS.has(c.check))) return null;
  const found: Omit<SentenceSpan, "id">[] = [];
  for (const check of failing) {
    const spots = locateIssue(check, fields);
    if (spots.length === 0) return null;
    for (const spot of spots) {
      const value = fields[spot.field];
      const [start, end] = sentenceAround(value, spot.start, spot.end);
      const problem = `${check.check}: "${value.slice(spot.start, spot.end)}"`;
      const same = found.find((f) => f.field === spot.field && f.start < end && start < f.end);
      if (same) {
        same.start = Math.min(same.start, start);
        same.end = Math.max(same.end, end);
        same.text = value.slice(same.start, same.end);
        if (!same.problems.includes(problem)) same.problems.push(problem);
      } else
        found.push({
          field: spot.field,
          start,
          end,
          text: value.slice(start, end),
          problems: [problem],
        });
    }
  }
  if (found.length > MAX_SENTENCES) return null;
  return found.map((f, i) => ({ ...f, id: `S${i + 1}` }));
}

/**
 * The fields with each sentence replaced by its fix (an empty fix removes it). A sentence without a
 * fix stays as it was. Line breaks in a fix are flattened, so the article's layout stays.
 */
export function applySentenceFixes(
  fields: ArticleFields,
  spans: SentenceSpan[],
  fixes: { id: string; text: string }[],
): ArticleFields {
  const byId = new Map(fixes.map((f) => [f.id, f.text.replace(/\s*\n\s*/g, " ").trim()]));
  const out = { ...fields };
  const ordered = [...spans].sort((a, b) => b.start - a.start); // from the end: offsets stay valid
  for (const span of ordered) {
    const fix = byId.get(span.id);
    if (fix === undefined) continue;
    const value = out[span.field];
    let { start, end } = span;
    // Never empty a whole paragraph, a section's only text or an FAQ answer: keep the sentence
    // (its check stays failing, for the editor) rather than leave a heading with nothing under it.
    if (fix === "" && wholeBlock(value, start, end)) continue;
    // A removed sentence takes one neighbouring space with it.
    if (fix === "" && value[end] === " ") end++;
    else if (fix === "" && start > 0 && value[start - 1] === " ") start--;
    out[span.field] = value.slice(0, start) + fix + value.slice(end);
  }
  return out;
}

/** The span is all the text of its paragraph or list item (nothing else on its line). */
function wholeBlock(value: string, start: number, end: number): boolean {
  const lineStart = value.lastIndexOf("\n", start - 1) + 1;
  const nl = value.indexOf("\n", end);
  const line = value.slice(lineStart, nl < 0 ? value.length : nl);
  const rest = line.replace(value.slice(start, end), "").replace(LINE_MARKER, "").trim();
  return rest === "";
}
