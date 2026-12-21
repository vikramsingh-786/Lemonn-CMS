/**
 * The Mac publisher: sends the autopilot's articles to WordPress from a machine on the company VPN
 * (WordPress's firewall lets only the VPN in; 21 Dec 2026). Every minute it asks the CMS for the
 * next article (POST /api/publisher/next), uploads its banner and sends the post with the same
 * code the editor's browser uses (wordpress-api.ts), and reports what WordPress answered (POST
 * /api/publisher/result). The CMS keeps the order and the 5-minute gap; the WordPress login stays
 * on this Mac.
 *
 * Runs with Node 24 (type stripping): node scripts/publisher.ts [--once | --check]
 *   --check: tries the CMS and WordPress once and says what works; sends nothing.
 *   --once: one round (send at most one article), then exits.
 * Settings come from ~/.config/lemonn-publisher.env (or PUBLISHER_ENV_FILE), KEY=VALUE lines:
 *   CMS_URL=https://lemonn-cms.vercel.app
 *   PUBLISHER_TOKEN=<the same value as in Vercel>
 *   WORDPRESS_USERNAME=<WordPress user>
 *   WORDPRESS_APP_PASSWORD=<its Application Password>
 * scripts/install-publisher.sh sets it up to start with the Mac (launchd).
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  deleteMedia,
  pushPost,
  trashPost,
  uploadMedia,
  withImage,
  WordPressError,
  type WordPressFields,
  type WordPressPayload,
  type WordPressTarget,
} from "../src/features/articles/wordpress-api.ts";

const EVERY_MS = 60_000;

type Job = {
  id: string;
  version: number;
  headline: string;
  test: boolean;
  prepared: {
    url: string;
    postType: string;
    post: WordPressPayload;
    fields: WordPressFields;
    dryRun: boolean;
    existingId: number | null;
    image: {
      mimeType: string;
      filename: string;
      alt: string;
      mediaId: number | null;
      replacedMediaId: number | null;
    } | null;
  };
  imageBase64: string | null;
};

type Settings = { cms: string; token: string; username: string; appPassword: string };

function log(...parts: unknown[]) {
  console.log(new Date().toISOString(), ...parts);
}

/** KEY=VALUE lines (# comments, optional quotes); the environment wins. */
export function readSettings(
  file: string,
  env: Record<string, string | undefined> = process.env,
): Settings {
  const values: Record<string, string> = {};
  try {
    for (const line of readFileSync(file, "utf8").split("\n")) {
      const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
      if (m && !line.trimStart().startsWith("#"))
        values[m[1]!] = m[2]!.replace(/^(["'])(.*)\1$/, "$2");
    }
  } catch {
    // No file: everything must be in the environment.
  }
  const get = (k: string) => env[k] ?? values[k] ?? "";
  const settings = {
    cms: get("CMS_URL").replace(/\/+$/, ""),
    token: get("PUBLISHER_TOKEN"),
    username: get("WORDPRESS_USERNAME"),
    appPassword: get("WORDPRESS_APP_PASSWORD"),
  };
  const missing = Object.entries({
    CMS_URL: settings.cms,
    PUBLISHER_TOKEN: settings.token,
    WORDPRESS_USERNAME: settings.username,
    WORDPRESS_APP_PASSWORD: settings.appPassword,
  })
    .filter(([, v]) => !v)
    .map(([k]) => k);
  if (missing.length > 0) throw new Error(`Missing in ${file}: ${missing.join(", ")}`);
  if (!/^https:\/\//.test(settings.cms)) throw new Error("CMS_URL must start with https://");
  return settings;
}

async function cms<T>(s: Settings, path: string, body: unknown): Promise<T> {
  const res = await fetch(`${s.cms}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${s.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  if (res.status === 401) throw new Error("The CMS refused PUBLISHER_TOKEN (401).");
  if (!res.ok) throw new Error(`The CMS answered ${res.status} on ${path}.`);
  return (await res.json()) as T;
}

/** Sends one article; reports back. Returns a line for the log. */
export async function sendJob(
  s: Settings,
  job: Job,
  fetchFn: typeof fetch = fetch,
  report = (body: unknown) =>
    cms<{ recorded: boolean; trash: boolean }>(s, "/api/publisher/result", body),
): Promise<string> {
  const { prepared } = job;
  const target: WordPressTarget = {
    url: prepared.url,
    postType: prepared.postType,
    username: s.username,
    appPassword: s.appPassword,
  };
  let uploaded: number | null = null;
  let result;
  try {
    if (prepared.image && prepared.image.mediaId === null && job.imageBase64)
      uploaded = await uploadMedia(
        target,
        {
          data: new Uint8Array(Buffer.from(job.imageBase64, "base64")),
          mimeType: prepared.image.mimeType,
          filename: prepared.image.filename,
          alt: prepared.image.alt,
        },
        fetchFn,
      );
    const { post, fields } = withImage(
      prepared.post,
      prepared.fields,
      uploaded ?? prepared.image?.mediaId ?? null,
      prepared.postType,
    );
    result = await pushPost(target, post, prepared.existingId, fetchFn, fields);
  } catch (e) {
    const message = e instanceof WordPressError ? e.message : "Sending to WordPress failed.";
    // WordPress never answered (off the VPN, firewall): not the article's fault, it waits.
    const unreachable = e instanceof WordPressError && e.unreachable;
    await report({
      id: job.id,
      version: job.version,
      ok: false,
      message,
      ...(unreachable && { unreachable: true }),
    });
    return unreachable
      ? `can't reach WordPress (is the VPN on?), "${job.headline}" waits: ${message}`
      : `failed "${job.headline}": ${message}`;
  }
  const answer = await report({
    id: job.id,
    version: job.version,
    ok: true,
    existingId: prepared.existingId,
    result,
    ...(uploaded !== null && { mediaId: uploaded }),
  });
  // Not recorded (the article changed meanwhile): don't leave a second post behind.
  if (answer.trash) await trashPost(target, result.postId, fetchFn);
  else if (uploaded !== null && prepared.image?.replacedMediaId)
    await deleteMedia(target, prepared.image.replacedMediaId, fetchFn);
  return answer.recorded
    ? `sent "${job.headline}" → ${result.link}`
    : `sent "${job.headline}" but the CMS didn't record it (removed again)`;
}

/** One round: ask, send at most one. */
async function round(s: Settings): Promise<void> {
  const next = await cms<{ job?: Job; waitMs?: number; idle?: boolean; error?: string }>(
    s,
    "/api/publisher/next",
    {},
  );
  if (next.error) return log("the CMS couldn't prepare the next article:", next.error);
  if (!next.job) return;
  if (next.job.prepared.dryRun) return log("WORDPRESS_DRY_RUN is on in Vercel: nothing sent.");
  log(await sendJob(s, next.job));
}

/**
 * --check: can this Mac reach the CMS, and WordPress's REST API with its login? Sends nothing.
 * Throws (so the install stops) when either fails.
 */
export async function check(
  s: Settings,
  fetchFn: typeof fetch = fetch,
  ask = () =>
    cms<{ job?: Job; waitMs?: number; idle?: boolean; wordpressUrl?: string }>(
      s,
      "/api/publisher/next",
      {},
    ),
): Promise<void> {
  const next = await ask().catch((e: unknown) => {
    throw new Error(`CMS: ${e instanceof Error ? e.message : e}`);
  });
  log(
    "CMS: OK",
    next.job
      ? `(next: "${next.job.headline}")`
      : next.waitMs
        ? "(waiting for the 5-minute gap)"
        : "(nothing to send)",
  );
  const wp = next.wordpressUrl ?? next.job?.prepared.url;
  if (!wp) throw new Error("WordPress: the CMS has no WORDPRESS_URL.");
  // The logged-in user: the same firewall path and login a send uses, and it changes nothing.
  const res = await fetchFn(`${wp}/wp-json/wp/v2/users/me`, {
    headers: {
      Authorization: `Basic ${Buffer.from(`${s.username}:${s.appPassword}`).toString("base64")}`,
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  if (!res) throw new Error(`WordPress ${wp}: can't be reached. Is the VPN on?`);
  const body = (await res.json().catch(() => null)) as { name?: unknown; code?: unknown } | null;
  if (res.ok) return log(`WordPress: OK, logged in as ${String(body?.name ?? s.username)}`);
  throw new Error(
    res.status === 401
      ? "WordPress refused WORDPRESS_USERNAME / WORDPRESS_APP_PASSWORD (401)."
      : res.status === 403 && typeof body?.code !== "string"
        ? "WordPress: a firewall refused this Mac (403). Is the VPN on? If it is, the firewall needs an exception."
        : `WordPress answered HTTP ${res.status}${typeof body?.code === "string" ? ` (${body.code})` : ""}.`,
  );
}

async function main() {
  const file = process.env.PUBLISHER_ENV_FILE ?? join(homedir(), ".config", "lemonn-publisher.env");
  const s = readSettings(file);
  const arg = process.argv[2];
  if (arg === "--check") return check(s);
  if (arg === "--once") return round(s);
  log(`publisher on: asking ${s.cms} every ${EVERY_MS / 1000} s`);
  for (;;) {
    await round(s).catch((e: unknown) => log("round failed:", e instanceof Error ? e.message : e));
    await new Promise((r) => setTimeout(r, EVERY_MS));
  }
}

if (import.meta.url === `file://${process.argv[1]}`)
  main().catch((e: unknown) => {
    log(e instanceof Error ? e.message : e);
    process.exit(1);
  });
