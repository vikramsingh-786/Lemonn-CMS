import "server-only";
import { randomUUID } from "node:crypto";
import { bodyHoles } from "@/features/research/body-format";
import { getRun } from "@/features/research/run-store";
import { db } from "@/lib/db";
import { publisherToken, telegramConfig, websiteNewsUrl, wordpressConfig } from "@/lib/env";
import { hashPassword } from "@/lib/password";
import { AUTOPILOT_EMAIL, ensureTelegramDefault, getAutopilot } from "./autopilot-settings";

export { AUTOPILOT_EMAIL };
import { fixArticle } from "./fix";
import { isChosen, notifyDrafts, tellChats } from "./telegram";
import { slugOf } from "./wordpress";
import {
  articleForDraft,
  generateArticleImage,
  getArticle,
  recordWordPressSend,
  saveArticle,
  sendToWordPress,
} from "./store";
import type { WordPressResult } from "./wordpress-api";
import { ALLOWABLE_CHECKS, type Article } from "./types";

/**
 * The autopilot (Settings → Schedule, on/off): every draft of a research run that finished after it
 * was switched on goes to the website by itself, the way an editor would take it:
 *
 *   1. Fix with AI on whatever checks fail (one more try if the first fails or leaves the body with
 *      an empty section or an unanswered FAQ question).
 *   2. Approve: partially verified claims and verification warnings are accepted, as are the checks
 *      a reviewer may allow (figures, copying, hype). Investment advice can't be allowed (SEBI), and
 *      a body with holes can't be sent: such an article is held for an editor.
 *   3. The banner image (two tries; then it is published without one).
 *   4. Send to WordPress (the post status is WORDPRESS_POST_STATUS): the first at once, then one
 *      every SEND_GAP_MS. WORDPRESS_SEND_FROM=server: the server sends. When WordPress's firewall
 *      lets only the company VPN in (21 Dec 2026), WORDPRESS_SEND_FROM=browser with
 *      PUBLISHER_TOKEN: a Mac on the VPN runs scripts/publisher.ts, which asks for the next article
 *      (nextForPublisher), sends it and reports back (publisherResult); the chats are told when it
 *      is away while articles wait.
 *
 * Mode "telegram" (telegram.ts): only the drafts chosen in reply to the bot's list, which also tells
 * the chats what was published or held.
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
/** Runs this old are no longer taken up (a switch turned on doesn't publish last week's drafts). */
const MAX_RUN_AGE_MS = 2 * 24 * 3_600_000;
/** Time each step needs to finish inside the tick (Fix with AI has a 115 s budget). */
const NEEDS_MS = { fix: 130_000, image: 110_000, send: 45_000 } as const;
const MAX_FIX_TRIES = 2;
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

/** The publisher's last call (WorkerTick row), and the last time the chats were told it's away. */
const PUBLISHER_ROW = "publisher";
const PUBLISHER_WARNED_ROW = "publisher-warned";
/** When the publisher last couldn't reach WordPress at all (off the VPN); reset by a send. */
const PUBLISHER_BLOCKED_ROW = "publisher-blocked";
/** Not heard from this long: away (it asks every minute). */
const PUBLISHER_AWAY_MS = 10 * 60_000;
const PUBLISHER_WARN_EVERY_MS = 60 * 60_000;

export type AutopilotReport = {
  status: "off" | "busy" | "idle" | "worked";
  actions: string[];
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

/** Its own notes on an article, newest last. */
const notes = (a: Article) =>
  a.history.filter((e) => e.kind === "autopilot" || e.note.startsWith(NOTE));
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

type DraftRef = { runId: string; candidateId: string; test: boolean };

/** The drafts the autopilot takes up, oldest run first, each run's drafts in its queue order. */
async function drafts(enabledAt: string): Promise<DraftRef[]> {
  const since = Math.max(Date.parse(enabledAt), Date.now() - MAX_RUN_AGE_MS);
  const runs = await db().researchRun.findMany({
    where: { stage: "completed", createdAt: { gte: new Date(since) } },
    orderBy: { createdAt: "asc" },
    select: { id: true },
  });
  const out: DraftRef[] = [];
  for (const { id } of runs) {
    const run = await getRun(id);
    for (const d of run?.drafts ?? [])
      out.push({ runId: id, candidateId: d.candidateId, test: run?.test === true });
  }
  return out;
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
  onlyChosen: boolean,
  /** A test run's article: no banner (no Gemini), sent as a WordPress draft. */
  test = false,
): Step | null {
  if (held(article) || article.status === "rejected") return null;
  if (article.status === "draft")
    return editorWorking(article) || (onlyChosen && !isChosen(article))
      ? null
      : { kind: "fix", article, test };
  if (article.wordpress) return null; // sent: done
  if (!test && !article.image && tries(article, "Banner image") < MAX_IMAGE_TRIES)
    return { kind: "image", article, test };
  if (!canSend || !sendDue) return null;
  return { kind: "send", article, test };
}

/** Stops the autopilot on an article: an editor takes it from here (the chats are told). */
async function hold(article: Article, reason: string, userId: string): Promise<void> {
  await note(article, `held for an editor: ${reason}`, userId);
  await tellChats(`Held for an editor: ${article.headline}\n${reason}`);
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
  const setting = await ensureTelegramDefault(
    await getAutopilot(),
    (telegramConfig()?.chatIds.length ?? 0) > 0,
  );
  if (!setting.enabled || !setting.updatedAt) return { status: "off", actions: [] };
  if (!(await lock())) return { status: "busy", actions: [] };
  const actions: string[] = [];
  try {
    const userId = await autopilotUserId();
    if (setting.mode === "telegram")
      await notifyDrafts(setting.updatedAt).catch((e: unknown) =>
        console.error("telegram list failed", e),
      );
    const config = wordpressConfig();
    const canSend =
      !!config && config.sendFrom === "server" && !!config.credentials && !config.dryRun;
    const list = await drafts(setting.updatedAt);
    // Each kind of step at most once an article a tick: a failed one waits for the next tick.
    const tried = new Set<string>();
    for (;;) {
      const last = await lastSend(userId);
      const sendDue = last === null || now() - last >= SEND_GAP_MS - GAP_SLACK_MS;
      let step: Step | null = null;
      for (const d of list) {
        const article = await articleForDraft(d.runId, d.candidateId, userId);
        if (!article) continue;
        step = nextStep(article, canSend, sendDue, setting.mode === "telegram", d.test);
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
    if (viaPublisher())
      await warnIfPublisherAway(now).catch((e: unknown) =>
        console.error("publisher check failed", e),
      );
  } finally {
    await unlock().catch((e: unknown) => console.error("autopilot unlock failed", e));
  }
  return { status: actions.length > 0 ? "worked" : "idle", actions };
}

// ---------- the Mac publisher (scripts/publisher.ts) ----------

/** Sends are made by the Mac publisher: WORDPRESS_SEND_FROM=browser with PUBLISHER_TOKEN. */
export function viaPublisher(): boolean {
  const config = wordpressConfig();
  return !!config && config.sendFrom === "browser" && !!publisherToken() && !config.dryRun;
}

async function tickAt(id: string): Promise<number | null> {
  const row = await db().workerTick.findUnique({ where: { id }, select: { at: true } });
  return row?.at.getTime() ?? null;
}

async function setTick(id: string, at: number): Promise<void> {
  await db().workerTick.upsert({
    where: { id },
    create: { id, at: new Date(at) },
    update: { at: new Date(at) },
  });
}

/** The publisher called: it's on (Settings shows when it was last seen). */
export async function publisherSeen(now = Date.now()): Promise<void> {
  await setTick(PUBLISHER_ROW, now);
}

/** When the publisher last called (null: never). */
export async function publisherLastSeen(): Promise<string | null> {
  const at = await tickAt(PUBLISHER_ROW);
  return at === null ? null : new Date(at).toISOString();
}

/** When the publisher last couldn't reach WordPress at all (null: not since its last send). */
export async function publisherLastBlocked(): Promise<string | null> {
  const at = await tickAt(PUBLISHER_BLOCKED_ROW);
  return at ? new Date(at).toISOString() : null;
}

export type PublisherJob = { article: Article; test: boolean };

/**
 * The article the publisher should send now, in the autopilot's order: approved by it (or by an
 * editor), banner made or given up on, not held. `waitMs`: one is ready but the last send was less
 * than SEND_GAP_MS ago. Null: nothing to send.
 */
export async function nextForPublisher(
  now = Date.now,
): Promise<PublisherJob | { waitMs: number } | null> {
  const setting = await getAutopilot();
  if (!setting.enabled || !setting.updatedAt) return null;
  const userId = await autopilotUserId();
  const last = await lastSend(userId);
  const waitMs = last === null ? 0 : SEND_GAP_MS - GAP_SLACK_MS - (now() - last);
  for (const d of await drafts(setting.updatedAt)) {
    const article = await articleForDraft(d.runId, d.candidateId, userId);
    if (!article) continue;
    const step = nextStep(article, true, true, setting.mode === "telegram", d.test);
    if (step?.kind !== "send") continue;
    return waitMs > 0 ? { waitMs } : { article, test: d.test };
  }
  return null;
}

/**
 * What WordPress answered the publisher: recorded like a browser send (by the Autopilot account),
 * the chats told. A failure counts as a try (held after MAX_SEND_TRIES). `trash`: the send wasn't
 * recorded (the article changed meanwhile), so the publisher removes the post it just made.
 */
export async function publisherResult(
  input:
    | {
        id: string;
        version: number;
        ok: true;
        existingId: number | null;
        result: WordPressResult & { created: boolean };
        mediaId?: number | null;
      }
    | { id: string; version: number; ok: false; message: string; unreachable?: true },
  now = Date.now,
): Promise<{ recorded: boolean; trash: boolean; message?: string }> {
  const article = await getArticle(input.id);
  if (!article) return { recorded: false, trash: input.ok && input.result.created };
  const userId = await autopilotUserId();
  const test = (await getRun(article.runId))?.test === true;
  if (input.ok) {
    const saved = await recordWordPressSend(
      input.id,
      {
        version: input.version,
        existingId: input.existingId,
        result: input.result,
        mediaId: input.mediaId ?? null,
      },
      userId,
    );
    if (!saved.ok) return { recorded: false, trash: input.result.created, message: saved.message };
    await setTick(PUBLISHER_BLOCKED_ROW, 0); // it reaches WordPress again
    await tellChats(
      `${test ? "Published (test, saved as a WordPress draft)" : "Published"}: ${article.headline}\n${sentLink(article, input.result.postId, test) ?? input.result.link}`,
    );
    return { recorded: true, trash: false };
  }
  const message = input.message.slice(0, 300);
  // WordPress never answered (Mac off the VPN, firewall): not the article's fault, so not a try;
  // it waits, and the chats are told (warnIfPublisherAway).
  if (input.unreachable) {
    await setTick(PUBLISHER_BLOCKED_ROW, now());
    return { recorded: true, trash: false };
  }
  if (tries(article, "Send to WordPress") + 1 >= MAX_SEND_TRIES)
    await hold(article, `Send to WordPress failed: ${message}`, userId);
  else await note(article, `Send to WordPress failed: ${message}`, userId);
  return { recorded: true, trash: false };
}

/**
 * Articles wait and the publisher hasn't called for a while, or calls but can't reach WordPress
 * (off the VPN): the chats are told, hourly at most.
 */
async function warnIfPublisherAway(now: () => number): Promise<void> {
  const seen = await tickAt(PUBLISHER_ROW);
  const blocked = await tickAt(PUBLISHER_BLOCKED_ROW);
  const cutOff = blocked !== null && blocked > 0 && now() - blocked < PUBLISHER_AWAY_MS;
  if (!cutOff && seen !== null && now() - seen < PUBLISHER_AWAY_MS) return;
  const job = await nextForPublisher(now);
  if (!job || !("article" in job)) return;
  const warned = await tickAt(PUBLISHER_WARNED_ROW);
  if (warned !== null && now() - warned < PUBLISHER_WARN_EVERY_MS) return;
  await setTick(PUBLISHER_WARNED_ROW, now());
  await tellChats(
    cutOff
      ? `Waiting for the publisher Mac: "${job.article.headline}" is ready, but the Mac can't reach WordPress. Connect it to the company VPN; it goes on from there.`
      : `Waiting for the publisher Mac: "${job.article.headline}" is ready, but the Mac that sends to WordPress (on the company VPN) hasn't been heard from${seen === null ? "" : " for a while"}. Turn it on and connect the VPN; it goes on from there.`,
  );
}
