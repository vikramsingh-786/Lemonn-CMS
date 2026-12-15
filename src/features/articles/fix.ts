import "server-only";
import { z } from "zod";
import { recordFixCall } from "@/features/research/background";
import { relevantExcerpt } from "@/features/research/extract";
import { seoTitleFollowsHeadline, DRAFT_LIMITS } from "@/features/research/draft-limits";
import {
  fixSentences,
  reviseArticle,
  type GeminiAccess,
  type ReviseInput,
} from "@/features/research/gemini";
import { getRun, loadEvidence } from "@/features/research/run-store";
import type { DraftCheck } from "@/features/research/types";
import { serverEnv } from "@/lib/env";
import { FetchError } from "@/lib/safe-fetch";
import { normalizeBody } from "@/features/research/body-format";
import { applySentenceFixes, sentencesToFix } from "./fix-spans";
import { checkArticle, getArticle, saveSchema } from "./store";
import type { ArticleFields, ArticleFixResponse } from "./types";

/** A second try when the first fix leaves a check failing (or breaks another one). */
const MAX_ATTEMPTS = 2;
/**
 * The fix's time budget, inside the route's 150 s limit: past it the platform cuts the request off
 * (a 504, and the fix already made is lost). A call starts only with MIN_CALL_MS left, and may run
 * until BUDGET_MS less the time the checks need afterwards.
 */
const BUDGET_MS = 115_000;
const CHECKS_MS = 10_000;
const MIN_CALL_MS = 20_000;
const PASSAGES_PER_CLAIM = 2;
const PASSAGE_CHARS = 1200;

const CHECK_NAMES = [
  "figures",
  "no_copying",
  "no_advice",
  "no_hype",
  "traceable",
  "attributed",
  "lengths",
] as const satisfies readonly DraftCheck["check"][];

const fixSchema = saveSchema
  .pick({
    headline: true,
    summary: true,
    body: true,
    seoTitle: true,
    seoDescription: true,
    category: true,
    tags: true,
  })
  .extend({ checks: z.array(z.enum(CHECK_NAMES)).min(1).max(8).optional() })
  .strict();

export type FixResult =
  | ({ ok: true } & ArticleFixResponse)
  | { ok: false; status: 400 | 404 | 422 | 502 | 503; message: string };

/**
 * "Fix with AI": Gemini rewrites only what the failing checks point at (a copied sentence, a
 * figure or sentence not in the evidence, advice or hype wording, a short body or missing FAQs),
 * from the story's claims and evidence, and the checks run again on its text. Nothing is saved:
 * the editor reviews the fixed text and saves it. `checks` limits it to some failing checks.
 */
export async function fixArticle(id: string, input: unknown): Promise<FixResult> {
  const started = Date.now();
  const parsed = fixSchema.safeParse(input);
  if (!parsed.success)
    return { ok: false, status: 400, message: "Invalid article: check every field." };
  const article = await getArticle(id);
  if (!article) return { ok: false, status: 404, message: "Article not found." };
  if (article.status !== "draft")
    return { ok: false, status: 422, message: "Only an article in editing can be fixed." };
  const env = serverEnv();
  if (!env.GEMINI_API_KEY)
    return { ok: false, status: 503, message: "Fixing needs GEMINI_API_KEY." };
  const run = await getRun(article.runId);
  const story = run?.candidates.find((c) => c.id === article.candidateId);
  if (!run || !story)
    return { ok: false, status: 404, message: "The research run for this article is gone." };

  const { checks: chosen, ...fields } = parsed.data;
  const only: readonly DraftCheck["check"][] | undefined = chosen;
  const before = await checkArticle(run, article.candidateId, fields);
  const passedBefore = new Set(before.filter((c) => c.passed).map((c) => c.check));
  // What to fix: the chosen failing checks, plus any a fix broke that passed before.
  const toFix = (checks: DraftCheck[]) =>
    checks.filter(
      (c) => !c.passed && (!only || only.includes(c.check) || passedBefore.has(c.check)),
    );
  if (toFix(before).length === 0)
    return {
      ok: false,
      status: 422,
      message: "Nothing to fix: these checks pass on the current text. Save to update the list.",
    };

  // The story's facts: its verified and partially verified claims with their evidence passages.
  const passages = await loadEvidence(run.runId);
  const evidence = new Map(story.evidence.map((e) => [e.id, e]));
  const claims: ReviseInput["claims"] = story.claims
    .filter(
      (a) =>
        a.materiality !== "low" && (a.status === "verified" || a.status === "partially_verified"),
    )
    .map((a) => ({
      claim: a.claim,
      status: a.status as "verified" | "partially_verified",
      figures: a.figures,
      unconfirmedFigures: a.unconfirmedFigures ?? [],
      evidence: a.links
        .filter((l) => l.relation === "supports")
        .map((l) => evidence.get(l.evidenceId))
        .filter((e) => e !== undefined)
        .slice(0, PASSAGES_PER_CLAIM)
        .map((e) => ({
          organisation: e.organisation,
          passage: passages[e.id]
            ? relevantExcerpt(
                passages[e.id]!.text,
                [{ text: a.claim, figures: a.figures }],
                PASSAGE_CHARS,
              )
            : e.excerpt || e.title,
        }))
        .filter((t) => t.passage),
    }));
  // The last answered call's token counts and cost, for the usage card.
  let usage: Record<string, number> | null = null;
  const access: GeminiAccess = {
    apiKey: env.GEMINI_API_KEY,
    model: env.GEMINI_MODEL_REASONING,
    spendCall: () => {},
    onUsage: (u) => (usage = u),
  };

  let current: ArticleFields = fields;
  let checks = before;
  const deadline = started + BUDGET_MS;
  const warnings = (story.flags ?? []).map((f) => f.note);

  // An SEO title that should just be the headline: no AI needed.
  if (
    toFix(checks).some((c) => c.check === "lengths") &&
    current.headline.trim().length <= DRAFT_LIMITS.seoTitle &&
    !seoTitleFollowsHeadline(current.headline, current.seoTitle)
  ) {
    current = { ...current, seoTitle: current.headline.trim() };
    checks = await checkArticle(run, article.candidateId, current);
  }

  for (let attempt = 0; attempt < MAX_ATTEMPTS && toFix(checks).length > 0; attempt++) {
    const left = deadline - Date.now() - CHECKS_MS;
    if (left < MIN_CALL_MS) break; // keep what is fixed so far
    // No retries inside the budget: a failed call is reported, and the editor tries again.
    const limits = { timeoutMs: left, retries: 0 };
    const sentences = sentencesToFix(toFix(checks), current);
    let next: ArticleFields;
    try {
      if (sentences) {
        // The fast path: only the sentences the checks point at.
        const out = await fixSentences(
          {
            sentences: sentences.map(({ id, text, problems }) => ({ id, text, problems })),
            claims,
            warnings,
          },
          access,
          limits,
        );
        next = applySentenceFixes(current, sentences, out.fixes);
      } else {
        const out = await reviseArticle(
          {
            article: {
              headline: current.headline,
              summary: current.summary,
              body: current.body,
              seoTitle: current.seoTitle,
              seoDescription: current.seoDescription,
            },
            problems: toFix(checks).map((c) => ({ check: c.check, note: c.note })),
            claims,
            warnings,
          },
          access,
          limits,
        );
        next = {
          ...current,
          headline: out.headline,
          summary: out.summary,
          body: out.body,
          seoTitle: out.seoTitle,
          seoDescription: out.seoDescription,
        };
      }
    } catch (e) {
      if (attempt > 0) break; // keep the first fix
      return {
        ok: false,
        status: 502,
        message: `Could not fix it: ${e instanceof FetchError ? e.message : "the AI is unavailable"}. Try again.`,
      };
    } finally {
      // Paid from the Gemini credits: counted on the /runs usage card.
      await recordFixCall(run.runId, usage).catch((err) =>
        console.error("recording the fix failed", err),
      );
      usage = null;
    }
    current = {
      ...current,
      headline: next.headline.trim().slice(0, 200),
      summary: next.summary.trim().slice(0, 1000),
      body: normalizeBody(next.body).slice(0, 20_000),
      seoTitle: next.seoTitle.trim().slice(0, 120),
      seoDescription: next.seoDescription.trim().slice(0, 320),
    };
    checks = await checkArticle(run, article.candidateId, current);
  }

  const wanted = toFix(before).map((c) => c.check);
  const failingNow = new Set(toFix(checks).map((c) => c.check));
  return {
    ok: true,
    fields: current,
    checks,
    fixed: wanted.filter((c) => !failingNow.has(c)),
    remaining: [...failingNow],
  };
}
