import "server-only";
import { randomUUID } from "node:crypto";
import { bodyHoles } from "@/features/research/body-format";
import { db } from "@/lib/db";
import { telegramConfig, websiteNewsUrl, wordpressConfig } from "@/lib/env";
import { hashPassword } from "@/lib/password";
import { AUTOPILOT_EMAIL, autopilotSince } from "./autopilot-settings";

export { AUTOPILOT_EMAIL };
import { fixArticle } from "./fix";
import { retryButton, sinceRetry } from "./autopilot-retry";
import { CHOSEN_NOTE, ensureTelegramWebhook, isChosen, notifyDrafts, tellChats } from "./telegram";
import { slugOf } from "./wordpress";
import { articleForDraft, generateArticleImage, saveArticle, sendToWordPress } from "./store";
import { ALLOWABLE_CHECKS, type Article } from "./types";

/**
 * The autopilot (no switch since 22 Dec 2026; on whenever the Telegram bot is set up): when a
 * research run finishes the bot sends its drafts to the chats (telegram.ts), and each draft tapped
 * Publish goes to the website by itself, the way an editor would take it:
 *
 *   1. Fix with AI on whatever checks fail (3 tries: a failed call, a body left with an empty
 *      section or an unanswered FAQ question, or a check it can't allow still failing).
 *   2. Approve: partially verified claims and verification warnings are accepted, as are the checks
 *      a reviewer may allow (figures, copying, hype). Investment advice can't be allowed (SEBI), and
 *      a body with holes can't be sent: such an article is held, with a "Try again" button on
 *      Telegram (autopilot-retry.ts).
 *   3. The banner image (two tries; then it is published without one).
 *   4. Send to WordPress (the post status is WORDPRESS_POST_STATUS): the first at once, then one
 *      every SEND_GAP_MS. Only with WORDPRESS_SEND_FROM=server: the server sends.
 *
 * The chats are told what was published or held.
 *
 * It runs in the background tick (every 5 minutes) when no research run is in progress, one step at
 * a time while the tick has time. Its actions are recorded in each article's history as by the
 * "Autopilot" account. An article an editor has started working on (edited, approved, rejected) is
 * left to them until they approve it; then the autopilot sends it like the others.
 */

/** Published articles are spaced this far apart. */
export const SEND_GAP_MS = 5 * 60_000;
/** The tick comes every 5 minutes, give or take: a send this close to the gap is due. */
const GAP_SLACK_MS = 30_000;
/**
 * Past this age a run's drafts are taken up only when chosen on Telegram: an article an editor
 * approved long ago isn't sent by itself.
 */
const RECENT_RUN_MS = 2 * 24 * 3_600_000;
/** Time each step needs to finish inside the tick (Fix with AI has a 115 s budget). */
const NEEDS_MS = { fix: 130_000, image: 110_000, send: 45_000 } as const;
/** Fix with AI: a failed call, a body left with holes, or checks it didn't clear (advice) count. */
const MAX_FIX_TRIES = 3;
const MAX_IMAGE_TRIES = 2;
const MAX_SEND_TRIES = 3;
/** Two ticks at once: only one works (WorkerTick row as a lease). */
const LOCK_ROW = "autopilot-lock";
const LOCK_MS = 290_000;

const AUTOPILOT_NAME = "Autopilot";
/** History notes the autopilot writes start with this. */
const NOTE = "Autopilot: ";
const HELD = `${NOTE}held for an editor`;

/** Editors' actions that mean someone is working on the draft. */
const EDITOR_KINDS = new Set(["saved", "ready", "rejected", "restored", "reopened"]);

export type AutopilotReport = {
  status: "off" | "busy" | "idle" | "worked";
  actions: string[];
  /**
   * When there is more to do (ms from now): 0 for a step that ran out of time, else when the next
   * send is due (the gap). Null when nothing is left, or only steps that failed this go (a later
   * tick retries them). The tick calls itself back then (research/continue.ts).
   */
  nextInMs: number | null;
};

/**
 * The account the autopilot acts as: deactivated, so no one can sign in with it, and hidden from
 * the users list.
 */
export async function autopilotUserId(): Promise<string> {
  const found = await db().user.findUnique({
    where: { email: AUTOPILOT_EMAIL },
    select: { id: true },
  });
  if (found) return found.id;
  const created = await db()
    .user.create({
      data: {
        email: AUTOPILOT_EMAIL,
        name: AUTOPILOT_NAME,
        passwordHash: await hashPassword(randomUUID()),
        role: "team",
        deactivatedAt: new Date(),
      },
      select: { id: true },
    })
    .catch(async (e: unknown) => {
      // Two ticks creating it at once: the other's account.
      if ((e as { code?: string }).code !== "P2002") throw e;
      return db().user.findUniqueOrThrow({
        where: { email: AUTOPILOT_EMAIL },
        select: { id: true },
      });
    });
  return created.id;
}

async function lock(): Promise<boolean> {
  const rows = await db().$queryRaw<{ id: string }[]>`
    INSERT INTO "WorkerTick" ("id", "at") VALUES (${LOCK_ROW}, now())
    ON CONFLICT ("id") DO UPDATE SET "at" = now()
      WHERE "WorkerTick"."at" < now() - make_interval(secs => ${LOCK_MS / 1000})
    RETURNING "id"`;
  return rows.length > 0;
}

async function unlock(): Promise<void> {
  await db().workerTick.update({ where: { id: LOCK_ROW }, data: { at: new Date(0) } });
}

/** Its own notes on an article since the last "Try again" (telegram.ts), newest last. */
const notes = (a: Article) =>
  sinceRetry(a).filter((e) => e.kind === "autopilot" || e.note.startsWith(NOTE));
const tries = (a: Article, what: string) =>
  notes(a).filter((e) => e.note.startsWith(`${NOTE}${what} failed`)).length;
const held = (a: Article) => notes(a).some((e) => e.note.startsWith(HELD));
/** An editor took the draft over: the autopilot doesn't touch it until it is approved. */
const editorWorking = (a: Article) =>
  a.history.some((e) => EDITOR_KINDS.has(e.kind) && e.userName !== AUTOPILOT_NAME);

async function note(article: Article, text: string, userId: string): Promise<void> {
  await db().articleEvent.create({
    data: {
      articleId: article.id,
      kind: "autopilot",
      note: `${NOTE}${text}`,
      version: article.version,
      userId,
    },
  });
}

type DraftRef = {
  runId: string;
  candidateId: string;
  test: boolean;
  /** Older than RECENT_RUN_MS: only a draft chosen on Telegram is taken up. */
  old: boolean;
};

/**
 * The articles the autopilot has a step for, oldest run first: drafts chosen on Telegram, and
 * approved articles not yet in WordPress, from every kept run (cleanup leaves about a week).
 * Light rows only (25 Dec 2026): reading every run's JSON and every draft each tick, every 5
 * minutes, used up the free database's monthly network transfer. A draft no one chose has no step.
 */
async function drafts(enabledAt: string): Promise<DraftRef[]> {
  const runs = await db().researchRun.findMany({
    where: { stage: "completed", createdAt: { gte: new Date(enabledAt) } },
    select: { id: true, createdAt: true },
  });
  if (runs.length === 0) return [];
  const made = new Map(runs.map((r) => [r.id, r.createdAt.getTime()]));
  const rows = await db().article.findMany({
    where: {
      runId: { in: [...made.keys()] },
      OR: [
        { status: "draft", events: { some: { note: { startsWith: CHOSEN_NOTE } } } },
        { status: "ready", wpPostId: null },
      ],
    },
    select: { runId: true, candidateId: true, createdAt: true },
  });
  if (rows.length === 0) return [];
  // Test runs (test-run.ts) are marked in their JSON: only that key is read.
  const ids = [...new Set(rows.map((r) => r.runId))];
  const tests = new Set(
    (
      await db().$queryRaw<{ id: string }[]>`
        SELECT id::text AS id FROM "ResearchRun"
        WHERE id = ANY(${ids}::uuid[]) AND data->>'test' = 'true'`
    ).map((r) => r.id),
  );
  return rows
    .sort(
      (a, b) =>
        made.get(a.runId)! - made.get(b.runId)! || a.createdAt.getTime() - b.createdAt.getTime(),
    )
    .map((r) => ({
      runId: r.runId,
      candidateId: r.candidateId,
      test: tests.has(r.runId),
      old: Date.now() - made.get(r.runId)! > RECENT_RUN_MS,
    }));
}

/** When the autopilot last sent an article (null: never). */
async function lastSend(userId: string): Promise<number | null> {
  const last = await db().articleEvent.findFirst({
    where: { kind: "sent", userId },
    orderBy: { at: "desc" },
    select: { at: true },
  });
  return last?.at.getTime() ?? null;
}

type Step =
  | { kind: "fix"; article: Article; test: boolean }
  | { kind: "image"; article: Article; test: boolean }
  | { kind: "send"; article: Article; test: boolean };

/** The next thing to do on `article`, or null (done, held, or an editor's). */
function nextStep(
  article: Article,
  canSend: boolean,
  sendDue: boolean,
  /** A test run's article: no banner (no Gemini), sent as a WordPress draft. */
  test = false,
): Step | null {
  if (held(article) || article.status === "rejected") return null;
  if (article.status === "draft")
    return editorWorking(article) || !isChosen(article) ? null : { kind: "fix", article, test };
  if (article.wordpress) return null; // sent: done
  if (!test && !article.image && tries(article, "Banner image") < MAX_IMAGE_TRIES)
    return { kind: "image", article, test };
  if (!canSend || !sendDue) return null;
  return { kind: "send", article, test };
}

/**
 * Stops the autopilot on an article: an editor takes it from here, or the chats tap "Try again",
 * which starts Fix with AI and the tries over (telegram.ts).
 */
async function hold(article: Article, reason: string, userId: string): Promise<void> {
  await note(article, `held for an editor: ${reason}`, userId);
  await tellChats(`Held for an editor: ${article.headline}\n${reason}`, retryButton(article.id));
}

/** Fix with AI, then approve. Holds the article when it can't be approved. */
async function fixAndApprove(article: Article, userId: string, test = false): Promise<string> {
  const failing = article.checks.filter((c) => !c.passed);
  let fields = {
    headline: article.headline,
    summary: article.summary,
    body: article.body,
    seoTitle: article.seoTitle,
    seoDescription: article.seoDescription,
    category: article.category,
    tags: article.tags,
  };
  const holesBefore = bodyHoles(article.body);
  // A test run's sample text isn't in any evidence: no AI is called on it (test-run.ts).
  if (!test && (failing.length > 0 || holesBefore.length > 0)) {
    const fixed = await fixArticle(article.id, fields);
    if (fixed.ok) fields = fixed.fields;
    else if (fixed.status !== 422) {
      // A slow or failed call: try again on a later tick, then approve what there is.
      if (tries(article, "Fix with AI") + 1 < MAX_FIX_TRIES) {
        await note(article, `Fix with AI failed: ${fixed.message}`, userId);
        return `fix failed (${article.headline})`;
      }
      await note(article, `Fix with AI failed again: ${fixed.message}`, userId);
    }
  }
  const holes = bodyHoles(fields.body);
  if (holes.length > 0) {
    if (tries(article, "Fix with AI") + 1 < MAX_FIX_TRIES) {
      await note(article, `Fix with AI failed to fill the body: ${holes.join("; ")}`, userId);
      return `fix left holes (${article.headline})`;
    }
    await hold(article, `the body still has ${holes.join("; ")}.`, userId);
    return `held (${article.headline})`;
  }
  const saved = await saveArticle(
    article.id,
    {
      ...fields,
      version: article.version,
      status: "ready",
      confirmPartial: true,
      confirmWarnings: true,
      allowChecks: [...ALLOWABLE_CHECKS],
    },
    userId,
  );
  if (!saved.ok) {
    if (saved.status === 409) return `changed meanwhile (${article.headline})`;
    // A check that can't be allowed still fails (investment advice): Fix with AI again on the next
    // tick, so it can rewrite those lines; held only once its tries are used.
    if (!test && tries(article, "Fix with AI") + 1 < MAX_FIX_TRIES) {
      await note(article, `Fix with AI failed to clear: ${saved.message}`, userId);
      return `fix didn't clear (${article.headline})`;
    }
    await hold(article, saved.message, userId);
    return `held (${article.headline})`;
  }
  const allowed = saved.article.checks.filter((c) => !c.passed).map((c) => c.check);
  await note(
    saved.article,
    allowed.length > 0
      ? `approved; checks still failing, allowed: ${allowed.join(", ").replaceAll("_", " ")}.`
      : "approved.",
    userId,
  );
  return `approved (${article.headline})`;
}

async function image(article: Article, userId: string): Promise<string> {
  const made = await generateArticleImage(article.id, userId);
  if (made.ok) return `image (${article.headline})`;
  const last = tries(article, "Banner image") + 1 >= MAX_IMAGE_TRIES;
  await note(
    article,
    `Banner image failed: ${made.message}${last ? " It will be published without one." : ""}`,
    userId,
  );
  return `image failed (${article.headline})`;
}

/**
 * The link the chats get once an article is sent: where lemonn-website shows it (lemonn_news has no
 * WordPress page), or, for a test run's WordPress draft, the post in wp-admin.
 */
function sentLink(article: Article, postId: number | undefined, test: boolean): string | null {
  if (test) {
    const wp = wordpressConfig()?.url;
    return wp && postId ? `${wp}/wp-admin/post.php?post=${postId}&action=edit` : null;
  }
  const slug = slugOf(article.headline);
  return slug ? `${websiteNewsUrl()}/${slug}` : null;
}

async function send(article: Article, userId: string, test = false): Promise<string> {
  const sent = await sendToWordPress(article.id, article.version, userId, { asDraft: test });
  if (sent.ok) {
    const link = sentLink(article, sent.article.wordpress?.postId, test);
    await tellChats(
      `${test ? "Published (test, saved as a WordPress draft)" : "Published"}: ${article.headline}${link ? `\n${link}` : ""}`,
    );
    return `sent (${article.headline})`;
  }
  if (sent.status === 409) return `changed meanwhile (${article.headline})`;
  if (tries(article, "Send to WordPress") + 1 >= MAX_SEND_TRIES)
    await hold(article, `Send to WordPress failed: ${sent.message}`, userId);
  else await note(article, `Send to WordPress failed: ${sent.message}`, userId);
  return `send failed (${article.headline})`;
}

/**
 * One go of the autopilot, until `deadline` (ms): steps are started only while they can finish.
 * Never throws for one article: its failure is in its history and the others go on.
 */
export async function autopilotStep(deadline: number, now = Date.now): Promise<AutopilotReport> {
  // Always on once the Telegram bot is set up (22 Dec 2026: no switch): drafts are published only
  // when tapped Publish on Telegram (or approved by an editor).
  const telegram = telegramConfig();
  // Connected before any chat is listed, so /start can tell a new chat its id.
  if (telegram) await ensureTelegramWebhook(now());
  if ((telegram?.chatIds.length ?? 0) === 0) return { status: "off", actions: [], nextInMs: null };
  if (!(await lock())) return { status: "busy", actions: [], nextInMs: null };
  const actions: string[] = [];
  let nextInMs: number | null = null;
  try {
    const since = await autopilotSince();
    const userId = await autopilotUserId();
    await notifyDrafts(since).catch((e: unknown) => console.error("telegram list failed", e));
    const config = wordpressConfig();
    const canSend =
      !!config && config.sendFrom === "server" && !!config.credentials && !config.dryRun;
    const list = await drafts(since);
    // Each kind of step at most once an article a tick: a failed one waits for the next tick.
    const tried = new Set<string>();
    for (;;) {
      const last = await lastSend(userId);
      const sendDue = last === null || now() - last >= SEND_GAP_MS - GAP_SLACK_MS;
      let step: Step | null = null;
      for (const d of list) {
        const article = await articleForDraft(d.runId, d.candidateId, userId);
        if (!article || (d.old && !isChosen(article))) continue;
        step = nextStep(article, canSend, sendDue, d.test);
        if (
          step &&
          !tried.has(`${article.id}:${step.kind}`) &&
          now() + NEEDS_MS[step.kind] <= deadline
        )
          break;
        step = null;
      }
      if (!step) break;
      tried.add(`${step.article.id}:${step.kind}`);
      try {
        if (step.kind === "fix") actions.push(await fixAndApprove(step.article, userId, step.test));
        else if (step.kind === "image") actions.push(await image(step.article, userId));
        else actions.push(await send(step.article, userId, step.test));
      } catch (e) {
        console.error("autopilot step failed", step.kind, step.article.id, e);
        const what = { fix: "Fix with AI", image: "Banner image", send: "Send to WordPress" };
        await note(step.article, `${what[step.kind]} failed: unexpected error.`, userId).catch(
          () => {},
        );
        actions.push(`${step.kind} error (${step.article.headline})`);
      }
    }
    // What is left, and when it can go: the tick calls itself back then, so a draft tapped Publish
    // any time goes out with the 5-minute gap without a tick every 5 minutes all day (30 Dec 2026).
    const last = await lastSend(userId);
    for (const d of list) {
      const article = await articleForDraft(d.runId, d.candidateId, userId);
      if (!article || (d.old && !isChosen(article))) continue;
      const step = nextStep(article, canSend, true, d.test);
      if (!step || tried.has(`${article.id}:${step.kind}`)) continue;
      const wait =
        step.kind === "send" && last !== null
          ? Math.max(0, last + SEND_GAP_MS - GAP_SLACK_MS - now())
          : 0;
      nextInMs = nextInMs === null ? wait : Math.min(nextInMs, wait);
    }
  } finally {
    await unlock().catch((e: unknown) => console.error("autopilot unlock failed", e));
  }
  return { status: actions.length > 0 ? "worked" : "idle", actions, nextInMs };
}
