import "server-only";
import { z } from "zod";
import { claimFacts, runDraftChecks } from "@/features/research/draft-checks";
import { recordImageCall } from "@/features/research/background";
import { istDay } from "@/features/research/retention";
import { getRun, isRunId, loadEvidence } from "@/features/research/run-store";
import { RETIRED_TOPICS, TOPICS } from "@/features/research/topics";
import type { DraftCheck, ResearchRun } from "@/features/research/types";
import type { Article as ArticleRow } from "@/generated/prisma/client";

type Row = ArticleRow & {
  updatedBy: { name: string } | null;
  events: {
    kind: string;
    note: string;
    version: number;
    at: Date;
    user: { name: string } | null;
  }[];
  image: {
    mimeType: string;
    createdAt: Date;
    wpMediaId: number | null;
    replacedWpMediaId: number | null;
    prompt: string;
  } | null;
};
const WITH_EDITOR = {
  updatedBy: { select: { name: true } },
  // The image's facts only: its bytes are served by /api/articles/[id]/image.
  image: {
    select: {
      mimeType: true,
      createdAt: true,
      wpMediaId: true,
      replacedWpMediaId: true,
      prompt: true,
    },
  },
  events: {
    orderBy: { at: "asc" },
    take: 200,
    select: { kind: true, note: true, version: true, at: true, user: { select: { name: true } } },
  },
} as const;
/** A rejection needs at least this much of a reason. */
const MIN_REASON = 3;
import { db } from "@/lib/db";
import { DEFAULT_DISCLAIMER, imageConfig, wordpressConfig } from "@/lib/env";
import {
  BLOCKING_CHECKS,
  type Article,
  type ArticleContext,
  type ArticleCounts,
  type ArticleEventKind,
  type ArticleFields,
  type ArticleStatus,
  type ArticleSummary,
  type UnreviewedDraft,
  type WordPressPrepared,
} from "./types";
import { renderBanner, widenImage } from "./banner";
import { toLines } from "./banner-spec";
import {
  bannerSpecFor,
  // generateImage, // Cloudflare Workers AI pictures: paused, see generateArticleImage
  generateGeminiImage,
  ImageError,
  scenePrompt,
} from "./images";
import { listView, needsSend } from "./list-view";
import { readMinutes, splitFaqs } from "./news-format";
import { bodyHtml, buildFields, buildPost, slugOf, sourceLine } from "./wordpress";
import {
  pushPost,
  trashPost,
  deleteMedia,
  uploadMedia,
  withImage,
  WordPressError,
  type WordPressResult,
} from "./wordpress-api";

const CATEGORIES = TOPICS.map((t) => t.name);
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Hard limits (abuse guards); the editorial limits are soft and reported by the length check. */
export const saveSchema = z
  .object({
    version: z.number().int().min(1),
    headline: z.string().trim().min(1).max(200),
    summary: z.string().trim().min(1).max(1000),
    body: z.string().trim().min(1).max(20_000),
    seoTitle: z.string().trim().min(1).max(120),
    seoDescription: z.string().trim().min(1).max(320),
    category: z
      .string()
      // Retired topics stay valid for articles that already have them.
      .refine((c) => CATEGORIES.includes(c) || RETIRED_TOPICS.includes(c), "Unknown category"),
    tags: z.array(z.string().trim().min(1).max(40)).max(10),
    status: z.enum(["draft", "ready", "rejected"]).optional(),
    confirmPartial: z.boolean().optional(),
    confirmWarnings: z.boolean().optional(),
    reason: z.string().trim().max(500).optional(),
  })
  .strict();

function toArticle(row: Row): Article {
  return {
    id: row.id,
    runId: row.runId,
    candidateId: row.candidateId,
    status: row.status as ArticleStatus,
    headline: row.headline,
    summary: row.summary,
    body: row.body,
    seoTitle: row.seoTitle,
    seoDescription: row.seoDescription,
    category: row.category,
    tags: row.tags,
    checks: row.checks as unknown as DraftCheck[],
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    updatedByName: row.updatedBy?.name ?? null,
    history: row.events.map((e) => ({
      kind: e.kind as ArticleEventKind,
      note: e.note,
      version: e.version,
      at: e.at.toISOString(),
      userName: e.user?.name ?? null,
    })),
    wordpress:
      row.wpPostId !== null && row.wpLink !== null
        ? {
            postId: row.wpPostId,
            link: row.wpLink,
            status: row.wpStatus ?? "",
            sentAt: (row.wpSentAt ?? row.updatedAt).toISOString(),
          }
        : null,
    testPage:
      row.testSlug && row.testPublishedAt
        ? { slug: row.testSlug, publishedAt: row.testPublishedAt.toISOString() }
        : null,
    image: row.image
      ? {
          mimeType: row.image.mimeType,
          createdAt: row.image.createdAt.toISOString(),
          wpMediaId: row.image.wpMediaId,
          replacedWpMediaId: row.image.replacedWpMediaId,
          prompt: row.image.prompt,
        }
      : null,
  };
}

/** Verification's warnings about the article's story (its flags). */
function warningsOf(run: ResearchRun, candidateId: string): string[] {
  return (run.candidates.find((c) => c.id === candidateId)?.flags ?? []).map((f) => f.note);
}

/**
 * The same deterministic checks the drafter ran, on the editor's text: every number must come
 * from the story's verified or partially verified claims or their evidence, no 12-word copies of
 * the evidence or original headline, no advice language, and the editorial lengths.
 */
export async function checkArticle(
  run: ResearchRun,
  candidateId: string,
  fields: ArticleFields,
): Promise<DraftCheck[]> {
  const story = run.candidates.find((c) => c.id === candidateId);
  if (!story) return [];
  const passages = await loadEvidence(run.runId);
  const evidence = new Map(story.evidence.map((e) => [e.id, e]));
  const claims = story.claims.filter(
    (a) =>
      a.materiality !== "low" && (a.status === "verified" || a.status === "partially_verified"),
  );
  const texts = [
    ...new Set(
      claims.flatMap((a) =>
        a.links.filter((l) => l.relation === "supports").map((l) => l.evidenceId),
      ),
    ),
  ].map((id) => passages[id]?.text ?? evidence.get(id)?.excerpt ?? evidence.get(id)?.title ?? "");
  // What official sources confirmed: verified claims and their official passages.
  const verified = claims.filter((a) => a.status === "verified");
  const officialTexts = verified.flatMap((a) =>
    a.links
      .filter((l) => l.relation === "supports" && passages[l.evidenceId])
      .map((l) => passages[l.evidenceId]!.text),
  );
  const partialFigures = claims
    .filter((a) => a.status === "partially_verified")
    .flatMap((a) => a.figures);
  return runDraftChecks(
    { ...fields, claimIdsUsed: ["edit"] },
    {
      // Claim text minus figures the official source did not confirm (a reporter's wrong figure).
      allowedText: [...claims.map(claimFacts), ...texts].join("\n"),
      givenIds: ["edit"],
      copySources: [...texts, story.headline, ...story.otherReports.map((r) => r.title)],
      // Only when there's a partly verified figure to attribute: no clutter on an all-verified story.
      ...(partialFigures.length > 0 && {
        attribution: {
          figures: partialFigures,
          confirmedText: [...verified.map(claimFacts), ...officialTexts].join("\n"),
        },
      }),
    },
  ).filter((c) => c.check !== "claim_ids"); // the editor writes freely; claim ids are the AI's
}

/** The article for a draft, created from the AI draft on first use. Null when there's no draft. */
export async function articleForDraft(
  runId: string,
  candidateId: string,
  userId: string,
): Promise<Article | null> {
  if (!isRunId(runId)) return null;
  const existing = await db().researchRun.findFirst({ where: { id: runId }, select: { id: true } });
  if (!existing) return null;
  const found = await db().article.findUnique({
    where: { runId_candidateId: { runId, candidateId } },
    include: WITH_EDITOR,
  });
  if (found) return toArticle(found);
  const run = await getRun(runId);
  const draft = run?.drafts.find((d) => d.candidateId === candidateId);
  if (!run || !draft) return null;
  const fields: ArticleFields = {
    headline: draft.headline,
    summary: draft.summary,
    body: draft.body,
    seoTitle: draft.seoTitle,
    seoDescription: draft.seoDescription,
    category: CATEGORIES.includes(draft.category) ? draft.category : CATEGORIES[0]!,
    tags: draft.tags,
  };
  const checks = await checkArticle(run, candidateId, fields);
  // Two clicks on "Edit" at once still make one article: the losing insert hits the unique
  // (runId, candidateId) constraint and reads the winner's article instead.
  try {
    const row = await db().article.create({
      data: {
        runId,
        candidateId,
        ...fields,
        checks: checks as unknown as object,
        updatedById: userId,
        events: {
          create: { kind: "created", note: "Opened from the AI draft", version: 1, userId },
        },
      },
      include: WITH_EDITOR,
    });
    return toArticle(row);
  } catch (e) {
    if ((e as { code?: string }).code !== "P2002") throw e;
    const row = await db().article.findUnique({
      where: { runId_candidateId: { runId, candidateId } },
      include: WITH_EDITOR,
    });
    return row ? toArticle(row) : null;
  }
}

export async function getArticle(id: string): Promise<Article | null> {
  if (!ID.test(id)) return null;
  const row = await db().article.findUnique({ where: { id }, include: WITH_EDITOR });
  return row ? toArticle(row) : null;
}

/** Newest edits first; optionally one run's articles. */
export async function listArticles(runId?: string): Promise<ArticleSummary[]> {
  if (runId !== undefined && !isRunId(runId)) return [];
  const rows = await db().article.findMany({
    where: runId ? { runId } : undefined,
    orderBy: { updatedAt: "desc" },
    take: 200,
    select: {
      id: true,
      runId: true,
      candidateId: true,
      status: true,
      headline: true,
      category: true,
      updatedAt: true,
      version: true,
      wpPostId: true,
      wpStatus: true,
      image: { select: { wpMediaId: true, mimeType: true } },
      updatedBy: { select: { name: true } },
      events: {
        where: { kind: { in: ["ready", "sent"] } },
        orderBy: { at: "desc" },
        take: 20,
        select: { kind: true, version: true, at: true, user: { select: { name: true } } },
      },
    },
  });
  // Generated pictures are saved as JPEG since Dec 2026: a PNG one is an older style (people,
  // drawn text, a logo). Text-card banners are PNG by design.
  const pictures = imageConfig()?.style !== "template";
  return rows.map(({ updatedBy, events, wpPostId, wpStatus, image, ...r }) => {
    const approval = r.status === "ready" ? events.find((e) => e.kind === "ready") : undefined;
    // A send records the article's version at that moment: a later version is unsent text.
    const lastSent = events.find((e) => e.kind === "sent");
    return {
      ...r,
      status: r.status as ArticleStatus,
      updatedAt: r.updatedAt.toISOString(),
      updatedByName: updatedBy?.name ?? null,
      approvedByName: approval?.user?.name ?? null,
      approvedAt: approval?.at.toISOString() ?? null,
      wordpressStatus: wpPostId !== null ? (wpStatus ?? "") : null,
      hasImage: image !== null,
      oldImage: pictures && image?.mimeType === "image/png",
      needsSend: needsSend({
        status: r.status,
        version: r.version,
        wpPostId,
        lastSentVersion: lastSent?.version ?? null,
        image,
      }),
      // Why a sent article needs sending again: edited text, or only a new image.
      sendReason:
        r.status !== "ready" || wpPostId === null
          ? null
          : !lastSent || lastSent.version < r.version
            ? "changed"
            : image !== null && image.wpMediaId === null
              ? "image"
              : null,
    };
  });
}

/** Midnight IST at the start of the IST day `daysAgo` days before `now`. */
function istDayStart(now: number, daysAgo = 0): Date {
  return new Date(`${istDay(now - daysAgo * 24 * 3_600_000)}T00:00:00+05:30`);
}

/** In editing, approved and still to send, and sent to WordPress since midnight IST. */
export async function articleCounts(now = Date.now()): Promise<ArticleCounts> {
  const [articles, sentToday] = await Promise.all([
    listArticles(),
    db().article.count({ where: { wpSentAt: { gte: istDayStart(now) } } }),
  ]);
  const views = articles.map(listView);
  return {
    editing: views.filter((v) => v === "draft").length,
    toSend: views.filter((v) => v === "to_send").length,
    sentToday,
  };
}

/**
 * Drafts of the runs since yesterday (IST) that nobody has opened yet, newest run first. Runs
 * older than that are cleaned up soon, so their unopened drafts are not offered.
 */
export async function listUnreviewedDrafts(now = Date.now()): Promise<UnreviewedDraft[]> {
  const rows = await db().$queryRaw<
    { runId: string; createdAt: Date; candidateId: string; headline: string; category: string }[]
  >`
    SELECT r."id"::text AS "runId", r."createdAt", d->>'candidateId' AS "candidateId",
           d->>'headline' AS "headline", COALESCE(d->>'category', '') AS "category"
    FROM "ResearchRun" r
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(r."data"->'drafts') = 'array' THEN r."data"->'drafts' ELSE '[]'::jsonb END
    ) AS d
    WHERE r."createdAt" >= ${istDayStart(now, 1)}
      AND NOT EXISTS (
        SELECT 1 FROM "Article" a WHERE a."runId" = r."id" AND a."candidateId" = d->>'candidateId'
      )
    ORDER BY r."createdAt" DESC
    LIMIT 50`;
  return rows.map(({ createdAt, ...r }) => ({ ...r, runCreatedAt: createdAt.toISOString() }));
}

/** The AI draft and the story's evidence, for the editor's fact sheet. */
export async function getArticleContext(article: Article): Promise<ArticleContext | null> {
  const run = await getRun(article.runId);
  const draft = run?.drafts.find((d) => d.candidateId === article.candidateId);
  const story = run?.candidates.find((c) => c.id === article.candidateId);
  if (!draft || !story) return null;
  return {
    draft,
    story: {
      headline: story.headline,
      url: story.url,
      publisher: story.publisher,
      publishedAt: story.publishedAt,
      claims: story.claims,
      evidence: story.evidence,
    },
    // An older article keeps its retired category as an option until an editor changes it.
    categories: CATEGORIES.includes(article.category)
      ? CATEGORIES
      : [...CATEGORIES, article.category],
    warnings: warningsOf(run!, article.candidateId),
  };
}

export type SaveResult =
  | { ok: true; article: Article }
  | { ok: false; status: 400 | 404 | 409 | 422; message: string; article?: Article };

/**
 * Saves an edit. Rules: the editor's version must be current (409 otherwise); checks are re-run;
 * "ready" needs the blocking checks (figures, copying, advice, hype) passing, and the editor's
 * confirmation that they checked the partially verified claims and verification's warnings, when
 * the story has them; rejecting needs a reason; changing a ready article's text sends it back to
 * editing. Every change of text or status is recorded in the article's history in the same
 * transaction (who, when, and the reason or confirmations).
 */
export async function saveArticle(id: string, input: unknown, userId: string): Promise<SaveResult> {
  const parsed = saveSchema.safeParse(input);
  if (!parsed.success)
    return { ok: false, status: 400, message: "Invalid article: check every field." };
  const current = await getArticle(id);
  if (!current) return { ok: false, status: 404, message: "Article not found." };
  const { version, status, confirmPartial, confirmWarnings, reason, ...fields } = parsed.data;
  if (version !== current.version)
    return {
      ok: false,
      status: 409,
      message: "This article was saved in another tab or window. Reload to see the latest version.",
      article: current,
    };

  const run = await getRun(current.runId);
  if (!run)
    return { ok: false, status: 404, message: "The research run for this article is gone." };
  const checks = await checkArticle(run, current.candidateId, fields);
  const changed = (Object.keys(fields) as (keyof ArticleFields)[]).some(
    (k) => JSON.stringify(fields[k]) !== JSON.stringify(current[k]),
  );
  const next: ArticleStatus =
    status ?? (changed && current.status === "ready" ? "draft" : current.status);
  // A rejected article goes back to editing first; it can't jump straight to ready.
  if (current.status === "rejected" && next === "ready")
    return {
      ok: false,
      status: 422,
      message: "Restore this article to editing before marking it ready.",
    };
  if (next === "rejected" && current.status !== "rejected" && (reason ?? "").length < MIN_REASON)
    return { ok: false, status: 422, message: "Give a reason for rejecting this article." };
  const warnings = warningsOf(run, current.candidateId);
  let partial = false;
  if (next === "ready") {
    const failing = checks.filter((c) => !c.passed && BLOCKING_CHECKS.includes(c.check));
    if (failing.length > 0)
      return {
        ok: false,
        status: 422,
        message: `Fix the failing checks first: ${failing.map((c) => c.check.replace("_", " ")).join(", ")}.`,
      };
    const draft = run.drafts.find((d) => d.candidateId === current.candidateId);
    partial = draft?.verificationStatus !== "verified";
    if (partial && !confirmPartial)
      return {
        ok: false,
        status: 422,
        message: "Confirm that you checked the partially verified claims.",
      };
    if (warnings.length > 0 && !confirmWarnings)
      return {
        ok: false,
        status: 422,
        message: "Confirm that you checked the verification warnings.",
      };
  }

  // The history entry for this save: a status change, else an edit of the text.
  let kind: ArticleEventKind | null = null;
  let note = "";
  if (next !== current.status) {
    if (next === "ready") {
      kind = "ready";
      note = [
        partial && "Confirmed the partially verified claims.",
        warnings.length > 0 &&
          `Confirmed ${warnings.length} verification warning${warnings.length === 1 ? "" : "s"}.`,
      ]
        .filter(Boolean)
        .join(" ");
    } else if (next === "rejected") {
      kind = "rejected";
      note = reason ?? "";
    } else if (current.status === "rejected") {
      kind = "restored";
    } else {
      kind = "reopened";
      note = status === undefined ? "Text changed after it was approved." : "";
    }
  } else if (changed) {
    kind = "saved";
  }

  // Conditional on the version: two saves racing can't both win. The history entry is written in
  // the same transaction, so a saved change always has its record.
  const saved = await db().$transaction(async (tx) => {
    const { count } = await tx.article.updateMany({
      where: { id, version },
      data: {
        ...fields,
        status: next,
        checks: checks as unknown as object,
        version: { increment: 1 },
        updatedById: userId,
      },
    });
    if (count === 0) return false;
    if (kind)
      await tx.articleEvent.create({
        data: { articleId: id, kind, note, version: version + 1, userId },
      });
    return true;
  });
  if (!saved)
    return {
      ok: false,
      status: 409,
      message: "This article was saved in another tab or window. Reload to see the latest version.",
    };
  return { ok: true, article: (await getArticle(id))! };
}

type Failure = { ok: false; status: 400 | 404 | 409 | 422 | 502 | 503; message: string };
export type SendResult = { ok: true; article: Article } | Failure;

const STALE = "This article was saved in another tab or window. Reload to see the latest version.";

/**
 * The checks every send makes: WordPress configured, the editor's version current (what is sent is
 * what they see), the article ready, its research run present. Then the post, built here from the
 * article (never from the browser).
 */
async function prepare(id: string, version: number) {
  const config = wordpressConfig();
  if (!config)
    return {
      ok: false as const,
      status: 503 as const,
      message: "WordPress isn't connected: set WORDPRESS_URL (and the WORDPRESS_* settings).",
    };
  const article = await getArticle(id);
  if (!article) return { ok: false as const, status: 404 as const, message: "Article not found." };
  if (article.version !== version)
    return { ok: false as const, status: 409 as const, message: STALE };
  if (article.status !== "ready")
    return {
      ok: false as const,
      status: 422 as const,
      message: "Approve the article before sending it.",
    };
  const context = await getArticleContext(article);
  if (!context)
    return {
      ok: false as const,
      status: 404 as const,
      message: "The research run for this article is gone.",
    };
  const image = article.image && {
    path: `/api/articles/${id}/image?v=${encodeURIComponent(article.image.createdAt)}`,
    mimeType: article.image.mimeType,
    filename: `${slugOf(article.headline) || "lemonn-news"}.${article.image.mimeType.split("/")[1] === "jpeg" ? "jpg" : article.image.mimeType.split("/")[1]}`,
    alt: article.headline,
    mediaId: article.image.wpMediaId,
    replacedMediaId: article.image.replacedWpMediaId,
  };
  return {
    ok: true as const,
    config,
    image,
    post: buildPost(article, context, config),
    fields: buildFields(article, config),
    existingId: article.wordpress?.postId ?? null,
  };
}

/**
 * Records a send: the post id, link and status on the article and a "sent" history entry, in one
 * transaction, conditional on the version and on the post id the send started from, so two sends
 * racing can't record two posts.
 */
async function record(
  id: string,
  version: number,
  existingId: number | null,
  result: WordPressResult & { created: boolean },
  postType: string,
  userId: string,
  /** The media id the image was just uploaded as (none: no image, or uploaded before). */
  mediaId: number | null = null,
): Promise<boolean> {
  return db().$transaction(async (tx) => {
    // The new image is in WordPress; the one it replaced is deleted there next (best effort).
    if (mediaId !== null)
      await tx.articleImage.updateMany({
        where: { articleId: id },
        data: { wpMediaId: mediaId, replacedWpMediaId: null },
      });
    const { count } = await tx.article.updateMany({
      where: { id, version, wpPostId: existingId },
      data: {
        wpPostId: result.postId,
        wpLink: result.link,
        wpStatus: result.status,
        wpSentAt: new Date(),
      },
    });
    if (count === 0) return false;
    await tx.articleEvent.create({
      data: {
        articleId: id,
        kind: "sent",
        note: [
          `${result.created ? "Created" : "Updated"} WordPress ${postType === "posts" ? "post" : postType} ${result.postId} (${result.status}).`,
          result.fieldsSaved === false &&
            `SEO fields not saved: ${result.fieldsError ?? "unknown error"}`,
        ]
          .filter(Boolean)
          .join(" "),
        version,
        userId,
      },
    });
    return true;
  });
}

const RACED = "This article changed or was sent from another tab. Reload and try again.";

/**
 * Sends a ready article to WordPress from the server (WORDPRESS_SEND_FROM=server; admins only, the
 * route checks): creates its post the first time and updates the same post after that.
 */
export async function sendToWordPress(
  id: string,
  version: number,
  userId: string,
): Promise<SendResult> {
  const ready = await prepare(id, version);
  if (!ready.ok) return ready;
  const { config, existingId } = ready;
  if (config.sendFrom !== "server" || !config.credentials)
    return {
      ok: false,
      status: 422,
      message: "WordPress is set to send from the browser (WORDPRESS_SEND_FROM=browser).",
    };
  const target = { url: config.url, postType: config.postType, ...config.credentials };
  if (config.dryRun) {
    console.info("WordPress dry run (nothing sent)", {
      target: config.url,
      postType: config.postType,
      existingId,
      post: ready.post,
      fields: ready.fields,
      image: ready.image,
    });
    return {
      ok: false,
      status: 422,
      message: "Dry run (WORDPRESS_DRY_RUN=1): nothing was sent. The request is in the server log.",
    };
  }
  let result;
  let uploaded: number | null = null;
  try {
    // The banner image first (once per image), then the post pointing at it.
    if (ready.image && ready.image.mediaId === null) {
      const bytes = await getArticleImage(id);
      if (bytes)
        uploaded = await uploadMedia(target, {
          data: bytes.data,
          mimeType: bytes.mimeType,
          filename: ready.image.filename,
          alt: ready.image.alt,
        });
    }
    const { post, fields } = withImage(
      ready.post,
      ready.fields,
      uploaded ?? ready.image?.mediaId ?? null,
      config.postType,
    );
    result = await pushPost(target, post, existingId, fetch, fields);
  } catch (e) {
    if (e instanceof WordPressError) return { ok: false, status: 502, message: e.message };
    throw e;
  }
  if (!(await record(id, version, existingId, result, config.postType, userId, uploaded))) {
    // Another send or save won: don't leave a second post behind.
    if (result.created) await trashPost(target, result.postId);
    return { ok: false, status: 409, message: RACED };
  }
  // The post now shows the new image: the replaced one leaves the Media Library.
  if (uploaded !== null && ready.image?.replacedMediaId)
    await deleteMedia(target, ready.image.replacedMediaId);
  return { ok: true, article: (await getArticle(id))! };
}

/** Step 1 of a browser send: the checks, and the post for the browser to send. */
export async function prepareWordPressSend(
  id: string,
  version: number,
): Promise<{ ok: true; prepared: WordPressPrepared } | Failure> {
  const ready = await prepare(id, version);
  if (!ready.ok) return ready;
  if (ready.config.sendFrom !== "browser")
    return {
      ok: false,
      status: 422,
      message: "WordPress is set to send from the server (WORDPRESS_SEND_FROM=server).",
    };
  return {
    ok: true,
    prepared: {
      url: ready.config.url,
      postType: ready.config.postType,
      post: ready.post,
      fields: ready.fields,
      dryRun: ready.config.dryRun,
      image: ready.image,
      existingId: ready.existingId,
      ...(ready.config.credentials && { login: ready.config.credentials }),
    },
  };
}

/**
 * Step 2 of a browser send: records what WordPress answered the browser. The link must be on
 * WORDPRESS_URL's site; the article must still be at the version that was prepared.
 */
export async function recordWordPressSend(
  id: string,
  input: {
    version: number;
    existingId: number | null;
    result: WordPressResult & { created: boolean };
    /** The media id this browser uploaded the image as, if it uploaded one. */
    mediaId?: number | null;
  },
  userId: string,
): Promise<SendResult> {
  const config = wordpressConfig();
  if (!config) return { ok: false, status: 503, message: "WordPress isn't connected." };
  if (!ID.test(id)) return { ok: false, status: 404, message: "Article not found." };
  if (new URL(input.result.link).origin !== new URL(config.url).origin)
    return { ok: false, status: 400, message: "That post link isn't on the WordPress site." };
  if (
    !(await record(
      id,
      input.version,
      input.existingId,
      input.result,
      config.postType,
      userId,
      input.mediaId ?? null,
    ))
  )
    return { ok: false, status: 409, message: RACED };
  return { ok: true, article: (await getArticle(id))! };
}

export type ImageResult =
  { ok: true; article: Article } | { ok: false; status: 404 | 422 | 502 | 503; message: string };

/**
 * Generates (or regenerates) a ready article's banner image from its headline and summary, with
 * Cloudflare Workers AI, replacing any earlier one (which must then be uploaded to WordPress again).
 * Recorded in the article's history.
 */
/**
 * The time the story reader and Cloudflare may take together, inside the image route's
 * maxDuration (120 s): the rest is for the caption, saving and the response.
 */
const IMAGE_DEADLINE_MS = 100_000;
/** Below this, Cloudflare is not asked at all (it rarely answers that fast). */
const MIN_IMAGE_WAIT_MS = 15_000;

export async function generateArticleImage(id: string, userId: string): Promise<ImageResult> {
  const config = imageConfig();
  if (!config)
    return {
      ok: false,
      status: 503,
      message:
        "Image generation isn't set up: add CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_AI_TOKEN in Vercel.",
    };
  const article = await getArticle(id);
  if (!article) return { ok: false, status: 404, message: "Article not found." };
  if (article.status !== "ready")
    return { ok: false, status: 422, message: "Approve the article before making its image." };
  let prompt: string;
  let fromStory: boolean;
  let concept: string | undefined;
  let image: { data: Uint8Array<ArrayBuffer>; mimeType: string };
  let model: string;
  if (config.style !== "template" && !config.gemini)
    return {
      ok: false,
      status: 503,
      message: "Banner pictures are made by Gemini now: add GEMINI_API_KEY in Vercel.",
    };
  if (config.style === "template") {
    // A Lemonn banner drawn by us: the text model only writes what it says.
    const made = await bannerSpecFor(article, config);
    prompt = toLines(made.spec);
    fromStory = made.fromStory;
    image = { data: await renderBanner(made.spec, article.category), mimeType: "image/png" };
    model = "lemonn-template";
  } else {
    // The prompt is always written from the story (editorial brief); editors don't write it.
    const started = Date.now();
    const scene = await scenePrompt(article, config);
    prompt = scene.prompt;
    fromStory = scene.fromStory;
    concept = "concept" in scene ? scene.concept : undefined;
    // The image model gets what is left of the image route's time, keeping room to finish the
    // banner, so a slow day ends in a clear message instead of a bare 504.
    const left = IMAGE_DEADLINE_MS - (Date.now() - started);
    if (left < MIN_IMAGE_WAIT_MS)
      return {
        ok: false,
        status: 502,
        message: "Writing the image prompt took too long. Try again in a minute.",
      };
    // Cloudflare Workers AI pictures (free allowance) are paused; Gemini makes them instead. To switch
    // back: uncomment these lines and the generateImage import, and remove the Gemini lines below.
    // picture = await generateImage(prompt, config, fetch, Math.min(60_000, left));
    // model = config.model;
    const gemini = config.gemini!;
    let picture;
    try {
      picture = await generateGeminiImage(prompt, gemini, fetch, Math.min(60_000, left));
      // Paid from the Gemini credits: counted on the /runs usage card. A failed count never
      // loses the picture.
      await recordImageCall(article.runId).catch((err) =>
        console.error("recording the image call failed", err),
      );
    } catch (e) {
      if (e instanceof ImageError) return { ok: false, status: 502, message: e.message };
      throw e;
    }
    // Wide 1200×630, as the website and social previews expect; no logo.
    // The caption is typed by us, not drawn by the model, so it is always spelt right.
    const label = "label" in scene ? scene.label : undefined;
    image = await widenImage(picture, label);
    if (label) prompt = `${prompt}\n\nCaption: ${label}`;
    model = gemini.model;
  }
  const regenerated = article.image !== null;
  await db().$transaction([
    db().articleImage.upsert({
      where: { articleId: id },
      create: {
        articleId: id,
        data: image.data,
        mimeType: image.mimeType,
        prompt,
        model,
        createdById: userId,
      },
      update: {
        data: image.data,
        mimeType: image.mimeType,
        prompt,
        model,
        createdById: userId,
        createdAt: new Date(),
        wpMediaId: null,
        // The image this replaces, if it was sent: deleted from WordPress with the next send.
        replacedWpMediaId: article.image?.wpMediaId ?? article.image?.replacedWpMediaId ?? null,
      },
    }),
    db().articleEvent.create({
      data: {
        articleId: id,
        kind: "image",
        note: [
          regenerated ? "Regenerated the banner image" : "Generated the banner image",
          fromStory
            ? concept
              ? ` (${concept}).`
              : "."
            : " from the headline (the story reader was unavailable).",
        ].join(""),
        version: article.version,
        userId,
      },
    }),
  ]);
  return { ok: true, article: (await getArticle(id))! };
}

/** The image's bytes and type, for serving and for sending to WordPress. */
export async function getArticleImage(
  id: string,
): Promise<{ data: Uint8Array<ArrayBuffer>; mimeType: string; wpMediaId: number | null } | null> {
  if (!ID.test(id)) return null;
  const row = await db().articleImage.findUnique({
    where: { articleId: id },
    select: { data: true, mimeType: true, wpMediaId: true },
  });
  return row ? { data: row.data, mimeType: row.mimeType, wpMediaId: row.wpMediaId } : null;
}

/** A slug for the test page: the headline's, with -2, -3 … when another article has it. */
async function freeTestSlug(id: string, headline: string): Promise<string> {
  const base = slugOf(headline) || "article";
  for (let n = 1; n < 50; n++) {
    const slug = n === 1 ? base : `${base}-${n}`;
    const taken = await db().article.findUnique({
      where: { testSlug: slug },
      select: { id: true },
    });
    if (!taken || taken.id === id) return slug;
  }
  return `${base}-${id.slice(0, 8)}`;
}

export type TestPageResult =
  { ok: true; article: Article } | { ok: false; status: 404 | 422; message: string };

/**
 * Shows an article on the CMS's test pages (/news, /news/<slug>) or takes it off: how the story
 * will look on the website, before anything goes to WordPress. Its slug stays while it is on, even
 * if the headline changes (like a published post's address). Rejected articles can't be shown.
 */
export async function setTestPage(
  id: string,
  on: boolean,
  userId: string,
): Promise<TestPageResult> {
  const article = await getArticle(id);
  if (!article) return { ok: false, status: 404, message: "Article not found." };
  if (on && article.status === "rejected")
    return { ok: false, status: 422, message: "Restore the article before test publishing it." };
  const slug = on ? (article.testPage?.slug ?? (await freeTestSlug(id, article.headline))) : null;
  const row = await db().article.update({
    where: { id },
    data: {
      testSlug: slug,
      testPublishedAt: on ? new Date() : null,
      events: {
        create: {
          kind: on ? "test_published" : "test_unpublished",
          note: on ? `/news/${slug}` : "",
          version: article.version,
          userId,
        },
      },
    },
    include: WITH_EDITOR,
  });
  return { ok: true, article: toArticle(row) };
}

/** Articles on the test pages, newest first (the /news list). */
export async function listTestPages() {
  const rows = await db().article.findMany({
    where: { testSlug: { not: null } },
    orderBy: { testPublishedAt: "desc" },
    take: 100,
    select: {
      id: true,
      testSlug: true,
      testPublishedAt: true,
      headline: true,
      summary: true,
      category: true,
      status: true,
      body: true,
      image: { select: { createdAt: true } },
    },
  });
  return rows.map((r) => ({
    readMinutes: readMinutes(`${r.summary} ${r.body}`),
    id: r.id,
    slug: r.testSlug!,
    publishedAt: r.testPublishedAt!.toISOString(),
    headline: r.headline,
    summary: r.summary,
    category: r.category,
    status: r.status as ArticleStatus,
    imageVersion: r.image?.createdAt.toISOString() ?? null,
  }));
}

/**
 * One test page: the article as it stands now, and its content as WordPress would get it (the
 * body, the source credit from verification, the disclaimer). Null when no article has the slug.
 */
export async function getTestPage(slug: string) {
  if (!/^[a-z0-9-]{1,100}$/.test(slug)) return null;
  const found = await db().article.findUnique({ where: { testSlug: slug }, select: { id: true } });
  const article = found && (await getArticle(found.id));
  if (!article) return null;
  const context = await getArticleContext(article);
  const disclaimer = wordpressConfig()?.disclaimer ?? DEFAULT_DISCLAIMER;
  // As the website shows it: the story, then the source credit and disclaimer, then the FAQs as
  // an accordion. WordPress gets the same text (its theme does the accordion).
  const { main, faqs } = splitFaqs(article.body);
  return {
    article,
    html: bodyHtml(main),
    sourceHtml: context ? sourceLine(context) : "",
    disclaimer,
    faqs: faqs.map((f) => ({ question: f.question, answerHtml: bodyHtml(f.answer) })),
    readMinutes: readMinutes(`${article.summary} ${article.body}`),
    wordpressSlug: slugOf(article.headline),
  };
}
