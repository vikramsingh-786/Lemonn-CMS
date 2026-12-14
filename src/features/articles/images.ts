import "server-only";
import type { GeminiImageAccess, ImageConfig } from "@/lib/env";
import { normaliseSpec, parseSpecReply, SPEC_INSTRUCTION, type BannerSpec } from "./banner-spec";
import { checkFigure } from "@/features/research/figures";
import { IMAGE_BRIEF } from "./image-brief";
import type { Article } from "./types";

/** Workers AI limits a prompt to 2048 characters. */
const MAX_PROMPT = 2048;
const TIMEOUT_MS = 60_000;

/** The prompt: the story's headline and summary, nothing else (the editor reviews every image). */
export function imagePrompt(article: Pick<Article, "headline" | "summary">): string {
  return `${article.headline.trim()}\n\n${article.summary.trim()}`.slice(0, MAX_PROMPT);
}

/**
 * How the text model is asked to turn a story into one picture. The image model can't write, so
 * anything with words or numbers (charts, screens, signs, documents) comes out as garbled text and
 * made-up figures: the picture shows the story through real people, places and things instead.
 */
const SCENE_INSTRUCTION = [
  "You write prompts for an image generator that cannot write words or numbers.",
  "Read the Indian business news story. First work out, silently: (1) the company or sector and",
  "what it makes, sells or does; (2) what happened (the event); (3) who it affects.",
  "Then describe ONE realistic photograph that combines them, so a reader recognises THIS story,",
  "not just the industry: the company's own world (its products, plants, stores, branches,",
  "workers, customers) shown in the middle of the event.",
  "Examples: a paint maker's share buyback: rows of paint tins in a factory warehouse while",
  "executives shake hands over a deal; slowing FMCG sales: a kirana owner beside full shelves of",
  "soap and biscuit packs with few customers; a bank raising deposit rates: an elderly couple",
  "smiling at a public-sector bank counter as a clerk hands over a deposit receipt.",
  "Use concrete details from the story (the product, the place, the people). Make the mood match",
  "the news: upbeat for good news, subdued for bad.",
  "Never include charts, graphs, arrows, screens, tickers, signboards, documents, logos, newspapers,",
  "banners or any visible words, letters or numbers.",
  "Set it in India. Say the lighting and the camera framing (wide shot).",
  "Under 80 words. Reply with the description only, as one paragraph.",
].join(" ");

/** Added to every picture description, for one consistent look. */
const STYLES = {
  // The brief's own prompt carries the look; this keeps the two rules FLUX most often breaks.
  editorial:
    "Premium, minimal but striking editorial photograph taken in India, like a business " +
    "magazine: precise composition, a bold natural angle, clean lines, one bold accent colour " +
    "against refined muted tones, real materials, natural daylight with character, crisp focus " +
    "and empty space; a real camera photograph, not AI art: not cinematic, not 3D, no glow, " +
    "no gold shine. " +
    "The scene is completely empty of people. " +
    "No text, letters, numbers or logos anywhere (the caption is added separately).",
  photo: "Editorial news photograph, natural light, shallow depth of field, photorealistic.",
} as const;
type PictureStyle = keyof typeof STYLES;

/**
 * Turns the story into a picture description with a Cloudflare text model (same token, free
 * allowance), so the image shows the story's point rather than the headline's words. Falls back to
 * the headline and summary if the text model fails, so an image is still made.
 */
export async function scenePrompt(
  article: Pick<Article, "headline" | "summary" | "body" | "category">,
  config: ImageConfig,
  fetchFn: typeof fetch = fetch,
): Promise<{ prompt: string; fromStory: boolean; concept?: string; label?: string }> {
  if (config.style === "photo") {
    // Some variety, so Regenerate tries a different picture.
    const scene = await askTextModel(
      SCENE_INSTRUCTION,
      storyText(article),
      config,
      220,
      0.8,
      fetchFn,
    );
    if (typeof scene === "string" && scene.trim().length > 0)
      return { prompt: withStyle(scene.replace(/^["']|["']$/g, ""), "photo"), fromStory: true };
    return { prompt: withStyle(imagePrompt(article), "photo"), fromStory: false };
  }
  // Lemonn's editorial brief: analyse the article, pick a concept, write the prompt (JSON).
  const reply = await askTextModel(
    IMAGE_BRIEF,
    `Category in the CMS: ${article.category}\n\n${storyText(article)}`,
    config,
    1200,
    0.6,
    fetchFn,
  );
  const brief = (typeof reply === "string" ? parseSpecReply(reply) : reply) as {
    prompt?: unknown;
    concept_name?: unknown;
    direction?: unknown;
    category?: unknown;
    label?: unknown;
  } | null;
  if (brief && typeof brief.prompt === "string" && brief.prompt.trim().length > 20) {
    const concept = [brief.category, brief.direction, brief.concept_name]
      .filter((x): x is string => typeof x === "string" && x.trim() !== "")
      .join(" · ")
      .slice(0, 200);
    return {
      prompt: withStyle(brief.prompt, "editorial"),
      fromStory: true,
      concept,
      label: imageLabel(brief.label, article),
    };
  }
  return {
    prompt: withStyle(imagePrompt(article), "editorial"),
    fromStory: false,
    label: imageLabel(null, article),
  };
}

/**
 * A figure with its unit, as the draft checks read them: "6%", "50 bps", "682 Cr", "₹1.2 lakh
 * crore", "2,994". Letters straight before the digits ("FY27", "Q2") are names, not figures.
 */
const LABEL_FIGURE =
  /(?<![\p{L}\d.,]|\p{L}-)\d(?:[\d,]*\d)?(?:\.\d+)?(?:\s*(?:%|per\s?cent(?!age)|bps\b|basis\s+points?|pp\b|percentage\s+points?|(?:lakhs?|lacs?)\s*(?:crores?|cr\b)|thousand\s*crores?|crores?|cr\b|lakhs?|million|billion|trillion|bn\b|mn\b|tn\b))?(?![\p{L}\d])/giu;

/**
 * Whether every figure in the caption is in the article as the same whole figure with the same
 * unit (checkFigure, as the draft checks use): "6%" needs "6%" or "6 per cent", not just a 6
 * somewhere; "₹682 Cr" needs 682 crore (or its exact conversion); "35" needs the number 35.
 */
export function labelFiguresInArticle(label: string, article: string): boolean {
  const figures = [...label.matchAll(LABEL_FIGURE)].map((m) => m[0].trim());
  return figures.every((f) => checkFigure(f, article).found);
}

/** At most this many characters are printed on an image (two lines at the caption's size). */
export const LABEL_MAX = 60;

/**
 * The caption printed on the image: the story reader's label when it is short and every figure in
 * it appears in the article (so nothing invented is printed), else the headline shortened.
 */
export function imageLabel(
  label: unknown,
  article: Pick<Article, "headline" | "summary" | "body">,
): string {
  const text =
    typeof label === "string"
      ? label
          .replace(/\s+/g, " ")
          .trim()
          .replace(/[.!]+$/, "")
      : "";
  const source = `${article.headline} ${article.summary} ${article.body}`;
  if (text && text.length <= LABEL_MAX && labelFiguresInArticle(text, source)) return text;
  // The headline without a trailing ": Report", cut at a word.
  const headline = article.headline.replace(/:\s*report$/i, "").trim();
  if (headline.length <= LABEL_MAX) return headline;
  return `${headline.slice(0, LABEL_MAX - 1).replace(/\s+\S*$/, "")}…`;
}

/** What the text model reads: headline, summary and the start of the body. */
const storyText = (article: Pick<Article, "headline" | "summary" | "body">) =>
  `${imagePrompt(article)}\n\n${article.body.trim().slice(0, 2500)}`;

/**
 * Asks the Cloudflare text model (same token, free allowance). Returns its reply (a string, or
 * already-parsed JSON for some models), or null when it fails, so callers can fall back.
 */
export async function askTextModel(
  system: string,
  user: string,
  config: ImageConfig,
  maxTokens: number,
  temperature: number,
  fetchFn: typeof fetch = fetch,
): Promise<unknown> {
  try {
    const response = await fetchFn(
      `https://api.cloudflare.com/client/v4/accounts/${config.accountId}/ai/run/${config.textModel}`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
          max_tokens: maxTokens,
          temperature,
        }),
        cache: "no-store",
        signal: AbortSignal.timeout(25_000),
      },
    );
    const body = (await response.json().catch(() => null)) as {
      result?: { response?: unknown };
    } | null;
    const reply = body?.result?.response;
    if (response.ok && reply !== undefined && reply !== null && reply !== "") return reply;
    console.error("text model failed", { status: response.status });
  } catch {
    console.error("text model failed: unreachable or timed out");
  }
  return null;
}

/**
 * The template banner's content, written from the story by the text model (layout, title, steps or
 * number, note). Falls back to the headline and summary as a key point, so a banner is always made.
 */
export async function bannerSpecFor(
  article: Pick<Article, "headline" | "summary" | "body">,
  config: ImageConfig,
  fetchFn: typeof fetch = fetch,
): Promise<{ spec: BannerSpec; fromStory: boolean }> {
  const reply = await askTextModel(SPEC_INSTRUCTION, storyText(article), config, 600, 0.4, fetchFn);
  const raw = typeof reply === "string" ? parseSpecReply(reply) : reply;
  return {
    spec: normaliseSpec(raw, article.headline, article.summary),
    fromStory: raw !== null && typeof raw === "object",
  };
}

/** The description plus the house style (once). */
export function withStyle(description: string, style: PictureStyle = "editorial"): string {
  const text = description.trim();
  const suffix = STYLES[style];
  return (text.includes(suffix) ? text : `${text} ${suffix}`).slice(0, MAX_PROMPT);
}

/** A failed generation, with a message safe to show editors (no response bodies, no token). */
export class ImageError extends Error {
  constructor(
    message: string,
    readonly httpStatus: number | null,
  ) {
    super(message);
    this.name = "ImageError";
  }
}

/** Plain words for a Cloudflare error status. */
export function describeImageFailure(status: number, reason?: string): string {
  // 7003: "Could not route to /accounts/…": the account id is wrong (often a zone id).
  if (reason && /\b7003\b|could not route/i.test(reason))
    return "Cloudflare doesn't recognise CLOUDFLARE_ACCOUNT_ID. Copy the Account ID from the Cloudflare dashboard (account home → Account ID), not a Zone ID.";
  if (status === 401 || status === 403)
    return `Cloudflare refused the token (${status}). Check CLOUDFLARE_AI_TOKEN (Workers AI permission) and CLOUDFLARE_ACCOUNT_ID.`;
  if (status === 404)
    return "Cloudflare doesn't know this model or account (404). Check CLOUDFLARE_IMAGE_MODEL and CLOUDFLARE_ACCOUNT_ID.";
  if (status === 429)
    return "Today's free Cloudflare image allowance is used up, or requests are too fast (429). Try again later (it resets at 05:30 IST).";
  if (status >= 500) return `Cloudflare had an error (${status}). Try again in a minute.`;
  return `Cloudflare answered ${status}${reason ? `: ${reason}` : ""}.`;
}

/** The image type from its first bytes (Workers AI returns JPEG, but don't assume). */
export function sniffImageType(bytes: Uint8Array): string | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47)
    return "image/png";
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  )
    return "image/webp";
  return null;
}

/**
 * Generates one image with Cloudflare Workers AI (POST /accounts/:id/ai/run/:model). Paused:
 * pictures come from generateGeminiImage (see generateArticleImage in store.ts).
 */
export async function generateImage(
  prompt: string,
  config: ImageConfig,
  fetchFn: typeof fetch = fetch,
  /** How long to wait for Cloudflare; less when the request's time is nearly used up. */
  timeoutMs = TIMEOUT_MS,
): Promise<{ data: Uint8Array<ArrayBuffer>; mimeType: string }> {
  let response: Response;
  try {
    response = await fetchFn(
      `https://api.cloudflare.com/client/v4/accounts/${config.accountId}/ai/run/${config.model}`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" },
        // 8: the model's most detailed setting. No seed: this model refuses one (5006), and picks a new one itself each time, so
        // "Regenerate" still gives a different picture.
        body: JSON.stringify({ prompt, steps: 8 }),
        cache: "no-store",
        signal: AbortSignal.timeout(timeoutMs),
      },
    );
  } catch (e) {
    const timeout = e instanceof Error && e.name === "TimeoutError";
    throw new ImageError(
      timeout
        ? `Cloudflare didn't return an image within ${Math.round(timeoutMs / 1000)} seconds. Try again.`
        : "Couldn't reach Cloudflare. Try again.",
      null,
    );
  }
  if (!response.ok) {
    // Cloudflare says why in errors[].message (e.g. 7003: the account id isn't one it knows).
    const detail = (await response.json().catch(() => null)) as {
      errors?: { code?: unknown; message?: unknown }[];
    } | null;
    const reason = detail?.errors
      ?.map((e) => [e.code, e.message].filter((x) => x !== undefined).join(": "))
      .filter(Boolean)
      .join("; ")
      .slice(0, 300);
    console.error("image generation failed", { status: response.status, reason });
    throw new ImageError(
      describeImageFailure(response.status, reason || undefined),
      response.status,
    );
  }
  const body = (await response.json().catch(() => null)) as {
    result?: { image?: unknown };
    image?: unknown;
  } | null;
  const base64 = body?.result?.image ?? body?.image;
  if (typeof base64 !== "string" || base64.length === 0)
    throw new ImageError("Cloudflare answered without an image.", response.status);
  const bytes = Buffer.from(base64, "base64");
  const data = new Uint8Array(new ArrayBuffer(bytes.length));
  data.set(bytes);
  const mimeType = sniffImageType(data);
  if (!mimeType) throw new ImageError("Cloudflare returned something that isn't an image.", 200);
  return { data, mimeType };
}

/** Plain words for a Gemini image error status. */
export function describeGeminiImageFailure(status: number, reason?: string): string {
  if (status === 400)
    return `Gemini refused the request (400)${reason ? `: ${reason}` : ""}. Check GEMINI_IMAGE_MODEL.`;
  if (status === 402)
    return "Gemini's prepaid credits are used up (402): top up in Google AI Studio → Billing, then try again.";
  if (status === 401 || status === 403)
    return `Gemini refused the key (${status}). Check GEMINI_API_KEY and that billing is active in Google AI Studio.`;
  if (status === 404)
    return "Gemini doesn't know this image model (404). Check GEMINI_IMAGE_MODEL.";
  if (status === 429)
    return "Too many Gemini image requests right now (429). Wait a minute and try again.";
  if (status >= 500) return `Gemini had an error (${status}). Try again in a minute.`;
  return `Gemini answered ${status}${reason ? `: ${reason}` : ""}.`;
}

/**
 * Generates one wide (16:9) picture with a Gemini image model (generateContent, image output only).
 * Banners are cropped to 1200×630 and captioned by us afterwards (widenImage).
 */
export async function generateGeminiImage(
  prompt: string,
  access: GeminiImageAccess,
  fetchFn: typeof fetch = fetch,
  /** How long to wait for Gemini; less when the request's time is nearly used up. */
  timeoutMs = TIMEOUT_MS,
): Promise<{ data: Uint8Array<ArrayBuffer>; mimeType: string }> {
  let response: Response;
  try {
    response = await fetchFn(
      `https://generativelanguage.googleapis.com/v1beta/models/${access.model}:generateContent`,
      {
        method: "POST",
        headers: { "x-goog-api-key": access.apiKey, "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: {
            responseModalities: ["IMAGE"],
            imageConfig: { aspectRatio: "16:9", imageSize: "1K" },
          },
        }),
        cache: "no-store",
        signal: AbortSignal.timeout(timeoutMs),
      },
    );
  } catch (e) {
    const timeout = e instanceof Error && e.name === "TimeoutError";
    throw new ImageError(
      timeout
        ? `Gemini didn't return an image within ${Math.round(timeoutMs / 1000)} seconds. Try again.`
        : "Couldn't reach Gemini. Try again.",
      null,
    );
  }
  if (!response.ok) {
    const detail = (await response.json().catch(() => null)) as {
      error?: { message?: unknown };
    } | null;
    const reason =
      typeof detail?.error?.message === "string" ? detail.error.message.slice(0, 300) : undefined;
    console.error("gemini image generation failed", { status: response.status, reason });
    throw new ImageError(describeGeminiImageFailure(response.status, reason), response.status);
  }
  const body = (await response.json().catch(() => null)) as {
    candidates?: {
      finishReason?: unknown;
      content?: { parts?: { inlineData?: { data?: unknown; mimeType?: unknown } }[] };
    }[];
    promptFeedback?: { blockReason?: unknown };
  } | null;
  const candidate = body?.candidates?.[0];
  const base64 = candidate?.content?.parts?.find((p) => typeof p.inlineData?.data === "string")
    ?.inlineData?.data;
  if (typeof base64 !== "string" || base64.length === 0) {
    // Safety filters, or the model answered in words only.
    const why = body?.promptFeedback?.blockReason ?? candidate?.finishReason;
    throw new ImageError(
      `Gemini answered without an image${typeof why === "string" ? ` (${why})` : ""}. Press Regenerate to try again.`,
      response.status,
    );
  }
  const bytes = Buffer.from(base64, "base64");
  const data = new Uint8Array(new ArrayBuffer(bytes.length));
  data.set(bytes);
  const mimeType = sniffImageType(data);
  if (!mimeType) throw new ImageError("Gemini returned something that isn't an image.", 200);
  return { data, mimeType };
}
