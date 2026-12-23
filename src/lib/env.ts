import "server-only";
import { z } from "zod";

/** Empty values count as missing. */
const optional = z
  .string()
  .trim()
  .optional()
  .transform((v) => v || undefined);

const modelId = (name: string, fallback: string) =>
  optional
    .transform((v) => v ?? fallback)
    .pipe(z.string().regex(/^[a-z0-9][a-z0-9.-]*$/, `${name} must be a model id like ${fallback}`));

const MAX_VERIFY_ERROR = "NEWS_RESEARCH_MAX_VERIFY must be a whole number from 1 to 20";

/** Server-only environment. Errors name the variable, never its value. Never send to the browser. */
const schema = z
  .object({
    TAVILY_API_KEY: optional,
    GEMINI_API_KEY: optional,
    /** Legacy name, used when GEMINI_MODEL_FAST is unset. */
    GEMINI_MODEL: optional,
    GEMINI_MODEL_FAST: optional,
    GEMINI_MODEL_REASONING: modelId("GEMINI_MODEL_REASONING", "gemini-3.8-flash"),
    /**
     * Tavily searches allowed per calendar month (IST), e.g. 1000 on the free plan: each
     * verification pass gets an equal share of what is left for the month's remaining scheduled
     * runs. Unset: no monthly cap (only the per-pass limit).
     */
    TAVILY_MONTHLY_LIMIT: optional
      .transform((v) => (v === undefined ? undefined : Number(v)))
      .pipe(
        z
          .number("TAVILY_MONTHLY_LIMIT must be a whole number of searches, e.g. 1000")
          .int("TAVILY_MONTHLY_LIMIT must be a whole number of searches, e.g. 1000")
          .min(0, "TAVILY_MONTHLY_LIMIT must be a whole number of searches, e.g. 1000")
          .optional(),
      ),
    /** Rupees per US dollar, for the money spent on the usage card (an estimate). Unset: 96. */
    USD_INR: optional
      .transform((v) => (v === undefined ? undefined : Number(v)))
      .pipe(
        z
          .number("USD_INR must be a number, e.g. 96")
          .positive("USD_INR must be above 0")
          .optional(),
      ),
    /**
     * The IST day the usage card counts from (YYYY-MM-DD): when the current paid API keys started,
     * so calls made with earlier keys don't count. Also the start of the month's Tavily count.
     * Unset: 2026-12-10, when the paid Gemini and Tavily keys started.
     */
    API_USAGE_FROM: optional.pipe(
      z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/, "API_USAGE_FROM must be a date like 2026-12-10")
        .refine(
          (v) => !Number.isNaN(Date.parse(`${v}T00:00:00+05:30`)),
          "API_USAGE_FROM must be a date like 2026-12-10",
        )
        .optional(),
    ),
    NEWS_RESEARCH_MAX_VERIFY: optional
      .transform((v) => (v === undefined ? 12 : Number(v)))
      .pipe(
        z
          .number(MAX_VERIFY_ERROR)
          .int(MAX_VERIFY_ERROR)
          .min(1, MAX_VERIFY_ERROR)
          .max(20, MAX_VERIFY_ERROR),
      ),
  })
  .transform(({ GEMINI_MODEL, GEMINI_MODEL_FAST, ...env }) => ({
    ...env,
    GEMINI_MODEL_FAST: GEMINI_MODEL_FAST ?? GEMINI_MODEL ?? "gemini-3.5-flash-lite",
  }))
  .refine((env) => /^[a-z0-9][a-z0-9.-]*$/.test(env.GEMINI_MODEL_FAST), {
    message: "GEMINI_MODEL_FAST must be a model id like gemini-3.5-flash-lite",
  });

export type ServerEnv = z.infer<typeof schema>;

export function serverEnv(): ServerEnv {
  return schema.parse(process.env);
}

/**
 * Who drives research runs: "browser" (the owner's open page calls /step in a loop, the default) or
 * "worker" (the cron tick, /api/research/tick, authenticated with CRON_SECRET).
 */
const workerSchema = z.object({
  RESEARCH_DRIVER: optional.pipe(z.enum(["browser", "worker"]).default("browser")),
  CRON_SECRET: optional.refine(
    (v) => v === undefined || /^[A-Za-z0-9]{16,}$/.test(v),
    "CRON_SECRET must be at least 16 letters or digits",
  ),
  /** BSE and NSE feeds (with SEBI and RBI) are read unless this is "0". */
  OFFICIAL_FEEDS_EXCHANGES: optional.transform((v) => v !== "0"),
  /**
   * Times (IST, 24-hour) at which the tick starts a research run by itself in worker mode, e.g.
   * "08:30,12:30,16:00". Unset: no scheduled runs.
   */
  RESEARCH_SCHEDULE: optional
    .refine(
      (v) =>
        v === undefined ||
        /^\s*(?:[01]\d|2[0-3]):[0-5]\d(?:\s*,\s*(?:[01]\d|2[0-3]):[0-5]\d)*\s*$/.test(v),
      'RESEARCH_SCHEDULE must be IST times like "08:30,12:30,16:00"',
    )
    .transform((v) =>
      [
        ...new Set(
          (v ?? "")
            .split(",")
            .map((t) => t.trim())
            .filter(Boolean),
        ),
      ].sort(),
    ),
  /**
   * The days (IST) scheduled runs happen on, as weekdays 0 Sunday … 6 Saturday: "all" (the default
   * since 23 Dec 2026: Saturday and Sunday too), "mon-fri", or names and ranges like "mon-sat" or
   * "mon,wed,sat". Runs by hand work on any day.
   */
  RESEARCH_DAYS: optional
    .transform((v) => parseDays(v ?? "all"))
    .refine(
      (v) => v.length > 0,
      'RESEARCH_DAYS must be days like "all", "mon-fri", "mon-sat" or "mon,wed,sat"',
    ),
  /** At most this many scheduled runs start per IST day (a guard against a mistyped schedule). */
  RESEARCH_SCHEDULE_MAX_PER_DAY: optional
    .transform((v) => (v === undefined ? 4 : Number(v)))
    .pipe(
      z
        .number("RESEARCH_SCHEDULE_MAX_PER_DAY must be a whole number from 1 to 12")
        .int("RESEARCH_SCHEDULE_MAX_PER_DAY must be a whole number from 1 to 12")
        .min(1, "RESEARCH_SCHEDULE_MAX_PER_DAY must be a whole number from 1 to 12")
        .max(12, "RESEARCH_SCHEDULE_MAX_PER_DAY must be a whole number from 1 to 12"),
    ),
});

export type WorkerEnv = z.infer<typeof workerSchema>;

const DAY_CODES = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/** "all", "mon-fri", "mon,wed,sat" → sorted weekdays (0 Sunday … 6 Saturday); [] when not valid. */
export function parseDays(text: string): number[] {
  const t = text.trim().toLowerCase();
  if (t === "all" || t === "daily") return [0, 1, 2, 3, 4, 5, 6];
  if (t === "weekdays") return [1, 2, 3, 4, 5];
  const days = new Set<number>();
  for (const part of t.split(",").map((p) => p.trim())) {
    const range = /^([a-z]{3})[a-z]*\s*(?:-\s*([a-z]{3})[a-z]*)?$/.exec(part);
    const from = range ? DAY_CODES.indexOf(range[1]!) : -1;
    const to = range?.[2] ? DAY_CODES.indexOf(range[2]) : from;
    if (from < 0 || to < 0) return [];
    // A range wraps past Saturday ("fri-mon": Friday to Monday).
    for (let d = from; ; d = (d + 1) % 7) {
      days.add(d);
      if (d === to) break;
    }
  }
  return [...days].sort((a, b) => a - b);
}

export function workerEnv(): WorkerEnv {
  return workerSchema.parse(process.env);
}

const DISCLAIMER =
  "This article is for information only and is not investment advice. Investments in securities markets are subject to market risks; read all related documents carefully before investing.";

/**
 * Sending articles to WordPress (REST API + an Application Password). WORDPRESS_SEND_FROM decides
 * who connects to WordPress: "server" (the default since 22 Dec 2026: Vercel, with
 * WORDPRESS_USERNAME and WORDPRESS_APP_PASSWORD; needs the site to accept requests from Vercel, as
 * zing.trade/blog does) or "browser" (the admin's own browser, which must be on a network the
 * site's firewall allows; each admin enters their own Application Password there, never stored on
 * the server; the autopilot can't publish). Categories and post
 * status are settings, so moving from the test category and drafts to live posts needs no code change.
 */
const wordpressSchema = z.object({
  WORDPRESS_URL: optional
    .refine(
      (v) => v === undefined || /^https:\/\/[^\s/]+(\/[^\s]*)?$/.test(v),
      "WORDPRESS_URL must be an https:// address, like https://example.com/wordpress",
    )
    .transform((v) => v?.replace(/\/+$/, "")),
  WORDPRESS_SEND_FROM: optional.pipe(z.enum(["browser", "server"]).default("server")),
  /** The post type's REST base: lemonn_news (default, the news post type) or posts. */
  WORDPRESS_POST_TYPE: optional
    .refine(
      (v) => v === undefined || /^[a-z0-9_-]+$/.test(v),
      "WORDPRESS_POST_TYPE must be a post type's REST base, like lemonn_news or posts",
    )
    .transform((v) => v ?? "lemonn_news"),
  /** "1": "Send to WordPress" shows the exact request and sends nothing. */
  WORDPRESS_DRY_RUN: optional.transform((v) => v === "1"),
  WORDPRESS_USERNAME: optional,
  WORDPRESS_APP_PASSWORD: optional,
  /**
   * Comma-separated category ids, e.g. "6396" (Stocks) or "465" (test), for WORDPRESS_POST_TYPE=posts
   * only (the lemonn_news post type has no categories). Unset: WordPress's default.
   */
  WORDPRESS_CATEGORY_IDS: optional
    .refine(
      (v) => v === undefined || /^\d+(\s*,\s*\d+)*$/.test(v),
      'WORDPRESS_CATEGORY_IDS must be category ids like "465" or "6396,471"',
    )
    .transform((v) => (v ? [...new Set(v.split(",").map((id) => Number(id.trim())))] : [])),
  /** draft (default): an editor publishes in WordPress · pending: awaits review · publish: live. */
  WORDPRESS_POST_STATUS: optional.pipe(z.enum(["draft", "pending", "publish"]).default("draft")),
  /** Added at the end of every post. */
  WORDPRESS_DISCLAIMER: optional.transform((v) => v ?? DISCLAIMER),
});

export type WordPressConfig = {
  url: string;
  postType: string;
  dryRun: boolean;
  sendFrom: "browser" | "server";
  /**
   * WORDPRESS_USERNAME and WORDPRESS_APP_PASSWORD. Server mode: the server's login. Browser mode:
   * handed to the admin's browser for each send, so nobody types it (unset: each admin enters
   * their own login once).
   */
  credentials: { username: string; appPassword: string } | null;
  categoryIds: number[];
  status: "draft" | "pending" | "publish";
  disclaimer: string;
};

/**
 * The WordPress settings, or null when sending is off: no WORDPRESS_URL, or server mode without
 * WORDPRESS_USERNAME and WORDPRESS_APP_PASSWORD.
 */
export function wordpressConfig(): WordPressConfig | null {
  const env = wordpressSchema.parse(process.env);
  if (!env.WORDPRESS_URL) return null;
  const credentials =
    env.WORDPRESS_USERNAME && env.WORDPRESS_APP_PASSWORD
      ? { username: env.WORDPRESS_USERNAME, appPassword: env.WORDPRESS_APP_PASSWORD }
      : null;
  if (env.WORDPRESS_SEND_FROM === "server" && !credentials) return null;
  return {
    url: env.WORDPRESS_URL,
    postType: env.WORDPRESS_POST_TYPE,
    dryRun: env.WORDPRESS_DRY_RUN,
    sendFrom: env.WORDPRESS_SEND_FROM,
    credentials,
    categoryIds: env.WORDPRESS_CATEGORY_IDS,
    status: env.WORDPRESS_POST_STATUS,
    disclaimer: env.WORDPRESS_DISCLAIMER,
  };
}

/**
 * Banner images for ready articles. The picture is generated by Gemini (GEMINI_API_KEY,
 * GEMINI_IMAGE_MODEL, paid per image from the prepaid credits); its description is still written
 * by a Cloudflare Workers AI text model (free daily allowance), and template banners use only that.
 * Unset Cloudflare account or token: the image buttons are off. Cloudflare image generation
 * (CLOUDFLARE_IMAGE_MODEL) is paused: see generateArticleImage in features/articles/store.ts.
 */
const imageSchema = z.object({
  CLOUDFLARE_ACCOUNT_ID: optional.refine(
    (v) => v === undefined || /^[a-f0-9]{32}$/i.test(v),
    "CLOUDFLARE_ACCOUNT_ID must be the 32-character account id from the Cloudflare dashboard",
  ),
  CLOUDFLARE_AI_TOKEN: optional,
  CLOUDFLARE_IMAGE_MODEL: optional
    .refine(
      (v) => v === undefined || /^@cf\/[a-z0-9._/-]+$/i.test(v),
      "CLOUDFLARE_IMAGE_MODEL must be a Workers AI model like @cf/black-forest-labs/flux-1-schnell",
    )
    .transform((v) => v ?? "@cf/black-forest-labs/flux-1-schnell"),
  GEMINI_API_KEY: optional,
  /** Gemini's image model (Nano Banana). Unset: gemini-nano-banana-2.1. */
  GEMINI_IMAGE_MODEL: modelId("GEMINI_IMAGE_MODEL", "gemini-nano-banana-2.1"),
  /**
   * editorial (default): an editorial image conceived by the brief in image-brief.ts (no people),
   * with a typed caption; template: a text card drawn by us; photo: a realistic AI photo.
   * "illustration" is the old name for editorial and still works.
   */
  BANNER_STYLE: optional
    .refine(
      (v) => v === undefined || ["editorial", "illustration", "template", "photo"].includes(v),
      "BANNER_STYLE must be editorial, template or photo",
    )
    .transform((v): "editorial" | "template" | "photo" =>
      v === "template" || v === "photo" ? v : "editorial",
    ),
  /** Writes the picture description from the story. */
  CLOUDFLARE_PROMPT_MODEL: optional
    .refine(
      (v) => v === undefined || /^@cf\/[a-z0-9._/-]+$/i.test(v),
      "CLOUDFLARE_PROMPT_MODEL must be a Workers AI model like @cf/meta/llama-3.3-70b-instruct-fp8-fast",
    )
    // The larger model understands the story better; a description costs only a few neurons.
    .transform((v) => v ?? "@cf/meta/llama-3.3-70b-instruct-fp8-fast"),
});

export type ImageConfig = {
  accountId: string;
  token: string;
  model: string;
  textModel: string;
  style: "editorial" | "template" | "photo";
  /** The picture generator; null without GEMINI_API_KEY (pictures then can't be made). */
  gemini: GeminiImageAccess | null;
};

export type GeminiImageAccess = { apiKey: string; model: string };

/** The image generator's settings, or null when Cloudflare isn't configured. */
export function imageConfig(): ImageConfig | null {
  const env = imageSchema.parse(process.env);
  if (!env.CLOUDFLARE_ACCOUNT_ID || !env.CLOUDFLARE_AI_TOKEN) return null;
  return {
    accountId: env.CLOUDFLARE_ACCOUNT_ID,
    token: env.CLOUDFLARE_AI_TOKEN,
    model: env.CLOUDFLARE_IMAGE_MODEL,
    textModel: env.CLOUDFLARE_PROMPT_MODEL,
    style: env.BANNER_STYLE,
    gemini: env.GEMINI_API_KEY
      ? { apiKey: env.GEMINI_API_KEY, model: env.GEMINI_IMAGE_MODEL }
      : null,
  };
}

/** Banners can be made: Cloudflare is set up and, for pictures (not template cards), a Gemini key. */
export function canMakeImages(config: ImageConfig | null): boolean {
  return config !== null && (config.style === "template" || config.gemini !== null);
}

const telegramSchema = z.object({
  /** From @BotFather (/newbot). Unset: no Telegram. */
  TELEGRAM_BOT_TOKEN: optional.refine(
    (v) => v === undefined || /^\d+:[A-Za-z0-9_-]{30,}$/.test(v),
    "TELEGRAM_BOT_TOKEN must be the token @BotFather gave (digits:letters)",
  ),
  /** Chats whose replies choose drafts, comma-separated ids (the bot answers /start with yours). */
  TELEGRAM_CHAT_IDS: optional
    .refine(
      (v) => v === undefined || /^-?\d+(\s*,\s*-?\d+)*$/.test(v),
      'TELEGRAM_CHAT_IDS must be chat ids like "123456789" or "123,-100456"',
    )
    .transform((v) => (v ? [...new Set(v.split(",").map((id) => id.trim()))] : [])),
  /** Sent by Telegram with every update, so only Telegram can call the webhook. */
  TELEGRAM_WEBHOOK_SECRET: optional.refine(
    (v) => v === undefined || /^[A-Za-z0-9_-]{16,256}$/.test(v),
    "TELEGRAM_WEBHOOK_SECRET must be 16-256 letters, digits, _ or -",
  ),
});

export type TelegramConfig = { token: string; chatIds: string[]; secret: string };

/**
 * The Telegram bot that asks which drafts to publish (articles/telegram.ts). Null unless the token
 * and the webhook secret are both set.
 */
export function telegramConfig(): TelegramConfig | null {
  const env = telegramSchema.parse(process.env);
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_WEBHOOK_SECRET) return null;
  return {
    token: env.TELEGRAM_BOT_TOKEN,
    chatIds: env.TELEGRAM_CHAT_IDS,
    secret: env.TELEGRAM_WEBHOOK_SECRET,
  };
}

/**
 * Where lemonn-website shows a news article: WEBSITE_NEWS_URL + "/" + its slug. lemonn_news is
 * headless (WordPress serves no page for it), so the chats get this link, not WordPress's.
 */
const websiteSchema = z.object({
  WEBSITE_NEWS_URL: optional
    .refine(
      (v) => v === undefined || /^https:\/\/[^\s?#]+$/.test(v),
      "WEBSITE_NEWS_URL must be an https address, like https://lemonn.co.in/news",
    )
    .transform((v) => (v ?? "https://lemonn.co.in/news").replace(/\/+$/, "")),
});

/** The website's news address (no trailing slash). */
export function websiteNewsUrl(): string {
  return websiteSchema.parse(process.env).WEBSITE_NEWS_URL;
}

const websubSchema = z.object({
  WEBSUB_FEED_URL: optional.refine(
    (v) => v === undefined || v === "off" || /^https:\/\/[^\s#]+$/.test(v),
    'WEBSUB_FEED_URL must be an https address (the website\'s news feed) or "off"',
  ),
});

/**
 * The website's news feed, which the WebSub hub is told about after each publish (websub.ts):
 * WEBSUB_FEED_URL, else WEBSITE_NEWS_URL + "/feed.xml". Null with WEBSUB_FEED_URL=off.
 */
export function websubFeedUrl(): string | null {
  const v = websubSchema.parse(process.env).WEBSUB_FEED_URL;
  if (v === "off") return null;
  return v ?? `${websiteNewsUrl()}/feed.xml`;
}
