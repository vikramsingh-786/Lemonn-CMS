/**
 * Calls to WordPress's REST API, shared by the browser (WORDPRESS_SEND_FROM=browser: the admin's
 * browser on the company VPN, past the site's firewall) and the server (=server). No secrets live
 * here: the caller passes the credentials, and nothing logged includes them.
 */

/** What we send to WordPress (POST /wp-json/wp/v2/posts), built on the server from the article. */
export type WordPressPayload = {
  title: string;
  content: string;
  excerpt: string;
  slug: string;
  status: "draft" | "pending" | "publish";
  categories?: number[];
  /** The media item shown as the post's featured image. */
  featured_media?: number;
};

/**
 * ACF field values for the post, by field name (e.g. { seo: { title, description, keywords } }),
 * written through the "ACF to REST-API" plugin after the post is saved.
 */
export type WordPressFields = Record<string, unknown>;

/** What we keep from WordPress's answer. */
export type WordPressResult = {
  postId: number;
  link: string;
  status: string;
  /** null: no fields to write; false: the post was saved but its fields weren't. */
  fieldsSaved?: boolean | null;
  /** Why the fields weren't saved (when fieldsSaved is false). */
  fieldsError?: string;
};

export type WordPressTarget = {
  /** WORDPRESS_URL: the address before /wp-json, without a trailing slash. */
  url: string;
  /** WORDPRESS_POST_TYPE: the post type's REST base, e.g. "lemonn_news" or "posts". */
  postType: string;
  username: string;
  appPassword: string;
};

/** A failed WordPress call, with a message safe to show editors (no response bodies, no secrets). */
export class WordPressError extends Error {
  // A plain field, not a constructor parameter property: the Mac publisher runs this file with
  // Node's type stripping (scripts/publisher.ts), which doesn't support those.
  readonly httpStatus: number | null;
  /**
   * WordPress itself never answered: it couldn't be reached, or a firewall in front of it refused
   * (403 without a WordPress error code). From the Mac publisher this means "off the VPN", not a
   * problem with the article.
   */
  readonly unreachable: boolean;
  constructor(message: string, httpStatus: number | null, unreachable = httpStatus === null) {
    super(message);
    this.name = "WordPressError";
    this.httpStatus = httpStatus;
    this.unreachable = unreachable;
  }
}

const TIMEOUT_MS = 20_000;
const USER_AGENT = "LemonnNewsCMS/1.0 (+https://lemonn-cms.vercel.app)";
const inBrowser = () => typeof window !== "undefined";

/** Base64 of UTF-8 text, in the browser and on the server alike. */
function base64(text: string): string {
  let binary = "";
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** A plain-words message for a WordPress error status (and its error code, when it sent one). */
export function describeFailure(
  status: number,
  code?: string,
  fromBrowser = false,
  postType = "posts",
): string {
  if (status === 401)
    return fromBrowser
      ? "WordPress refused your username or application password (401). Forget the saved password and enter it again."
      : "WordPress refused the username or application password (401). Check WORDPRESS_USERNAME and WORDPRESS_APP_PASSWORD.";
  if (status === 403) {
    if (code === "rest_cannot_create" || code === "rest_cannot_edit")
      return "This WordPress user isn't allowed to create or edit posts (403). Give it the Editor or Administrator role.";
    if (code) return `WordPress refused the request (403, ${code}).`;
    // No WordPress error code: the answer came from a firewall or proxy in front of WordPress.
    return fromBrowser
      ? "A firewall in front of WordPress blocked the request (403, not WordPress itself). Connect to the company VPN and try again."
      : "A firewall in front of WordPress blocked the request (403, not WordPress itself). It must allow the REST API from the internet; the Vercel logs show which firewall answered.";
  }
  if (status === 404)
    return code === "rest_no_route"
      ? `WordPress has no "${postType}" post type in its REST API (404). Check WORDPRESS_POST_TYPE, and in CPT UI that the post type has "Show in REST API" on.`
      : "WordPress's REST API was not found (404). Check WORDPRESS_URL (the address before /wp-json).";
  if (status === 400)
    return code === "rest_invalid_param"
      ? "WordPress rejected a field (400). Check WORDPRESS_CATEGORY_IDS: every id must exist."
      : "WordPress rejected the post (400).";
  if (status === 429) return "WordPress is limiting requests (429). Try again in a minute.";
  if (status >= 500) return `WordPress had an error (${status}). Try again later.`;
  return `WordPress answered ${status}.`;
}

type Fetch = typeof fetch;

async function call(
  target: WordPressTarget,
  path: string,
  init: {
    method: "POST" | "DELETE";
    body?: unknown;
    /** A file upload instead of JSON: the bytes, their type and file name. */
    file?: { data: Blob | Uint8Array<ArrayBuffer>; mimeType: string; filename: string };
  },
  fetchFn: Fetch,
): Promise<Response> {
  const browser = inBrowser();
  try {
    return await fetchFn(`${target.url}/wp-json${path}`, {
      method: init.method,
      headers: {
        Authorization: `Basic ${base64(`${target.username}:${target.appPassword}`)}`,
        Accept: "application/json",
        // Some firewalls block requests that don't say what they are (browsers send their own).
        ...(!browser && { "User-Agent": USER_AGENT }),
        ...(init.body !== undefined && { "Content-Type": "application/json" }),
        ...(init.file && {
          "Content-Type": init.file.mimeType,
          "Content-Disposition": `attachment; filename="${init.file.filename}"`,
        }),
      },
      ...(init.body !== undefined && { body: JSON.stringify(init.body) }),
      ...(init.file && { body: init.file.data }),
      cache: "no-store",
      // WordPress authenticates by the password only: never send the browser's WordPress cookies.
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    const timeout = e instanceof Error && e.name === "TimeoutError";
    throw new WordPressError(
      timeout
        ? `WordPress didn't answer within ${TIMEOUT_MS / 1000} seconds.`
        : browser
          ? "Couldn't reach WordPress from this browser. Connect to the company VPN and try again."
          : "Couldn't reach WordPress. Check WORDPRESS_URL and that the site is open to the internet.",
      null,
      // A timeout isn't "unreachable": WordPress may have made the post and only answered late,
      // so it counts as a try (held after three) instead of being re-sent every minute.
      !timeout,
    );
  }
}

/**
 * The error for a failed answer. What answered (WordPress's error code, or a firewall's server and
 * ray headers and the start of its page) is logged for debugging; never shown to editors, and the
 * request's credentials are never logged.
 */
async function failure(response: Response, postType: string): Promise<WordPressError> {
  const text = await response.text().catch(() => "");
  let code: string | undefined;
  try {
    const body = JSON.parse(text) as { code?: unknown };
    if (typeof body?.code === "string") code = body.code;
  } catch {}
  const header = (name: string) => response.headers.get(name) ?? undefined;
  console.error("WordPress request failed", {
    status: response.status,
    code,
    server: header("server"),
    cfRay: header("cf-ray"),
    amzCfId: header("x-amz-cf-id"),
    contentType: header("content-type"),
    body: text.replace(/\s+/g, " ").slice(0, 300),
  });
  return new WordPressError(
    describeFailure(response.status, code, inBrowser(), postType),
    response.status,
    response.status === 403 && code === undefined,
  );
}

/** The post type's REST path: /wp/v2/<post type>[/<id>]. */
const postsPath = (target: WordPressTarget, id?: number) =>
  `/wp/v2/${target.postType}${id === undefined ? "" : `/${id}`}`;

/**
 * Creates the post, or updates `existingId`. An update leaves the post's status and slug as they
 * are in WordPress: a post someone published stays published (sending a new image or an edit must
 * not take it off the website), and its address never changes. A post deleted in WordPress since
 * (404 on update) is created again, in full, so "send" always ends with a post. Then writes `fields` (ACF) through the "ACF to
 * REST-API" plugin; a failure there doesn't undo the post, it is reported in fieldsSaved and
 * fieldsError.
 */
export async function pushPost(
  target: WordPressTarget,
  post: WordPressPayload,
  existingId: number | null,
  fetchFn: Fetch = fetch,
  fields: WordPressFields = {},
): Promise<WordPressResult & { created: boolean }> {
  let response =
    existingId !== null
      ? await call(
          target,
          postsPath(target, existingId),
          { method: "POST", body: forUpdate(post) },
          fetchFn,
        )
      : null;
  if (response?.status === 404) response = null; // gone in WordPress: make a new one
  const created = response === null;
  response ??= await call(target, postsPath(target), { method: "POST", body: post }, fetchFn);
  if (!response.ok) throw await failure(response, target.postType);
  const data = (await response.json().catch(() => null)) as {
    id?: unknown;
    link?: unknown;
    status?: unknown;
  } | null;
  if (typeof data?.id !== "number")
    throw new WordPressError("WordPress answered without a post id.", response.status);
  const result = {
    postId: data.id,
    link: typeof data.link === "string" ? data.link : `${target.url}/?p=${data.id}`,
    status: typeof data.status === "string" ? data.status : post.status,
    created,
    fieldsSaved: null as boolean | null,
  };
  if (Object.keys(fields).length === 0) return result;
  try {
    // ACF's own REST API first: with "Show in REST API" on the field group (ACF 5.11+, free too),
    // the post's endpoint takes the fields under `acf` and answers with them. A separate request,
    // so a field WordPress rejects never stops the post itself.
    const native = await call(
      target,
      postsPath(target, data.id),
      { method: "POST", body: { acf: fields } },
      fetchFn,
    );
    let nativeError: string | null = null;
    if (native.ok) {
      const body = (await native.json().catch(() => null)) as { acf?: unknown } | null;
      if (body?.acf && typeof body.acf === "object" && !Array.isArray(body.acf))
        return { ...result, fieldsSaved: true };
    } else nativeError = (await failure(native, target.postType)).message;
    // Else the "ACF to REST-API" plugin, where a site has it instead.
    const saved = await call(
      target,
      `/acf/v3/${target.postType}/${data.id}`,
      { method: "POST", body: { fields } },
      fetchFn,
    );
    if (saved.ok) return { ...result, fieldsSaved: true };
    const error = await failure(saved, target.postType);
    return {
      ...result,
      fieldsSaved: false,
      fieldsError:
        nativeError ??
        (saved.status === 404
          ? 'WordPress took no SEO fields: turn on "Show in REST API" on the Lemonn News field group (ACF), or activate the "ACF to REST-API" plugin.'
          : error.message),
    };
  } catch (e) {
    return {
      ...result,
      fieldsSaved: false,
      fieldsError: e instanceof WordPressError ? e.message : "Saving the fields failed.",
    };
  }
}

/** Moves a post to WordPress's trash (used when two sends raced and both created a post). */
export async function trashPost(
  target: WordPressTarget,
  postId: number,
  fetchFn: Fetch = fetch,
): Promise<void> {
  await call(target, postsPath(target, postId), { method: "DELETE" }, fetchFn).catch(
    () => undefined,
  );
}

/**
 * Uploads an image to WordPress's media library (POST /wp/v2/media) and sets its alt text (best
 * effort). Returns the media id, for featured_media and the banner field.
 */
export async function uploadMedia(
  target: WordPressTarget,
  file: { data: Blob | Uint8Array<ArrayBuffer>; mimeType: string; filename: string; alt: string },
  fetchFn: Fetch = fetch,
): Promise<number> {
  const response = await call(target, "/wp/v2/media", { method: "POST", file }, fetchFn);
  if (!response.ok) {
    const error = await failure(response, "media");
    throw new WordPressError(
      `Uploading the image failed: ${error.message}`,
      error.httpStatus,
      error.unreachable,
    );
  }
  const data = (await response.json().catch(() => null)) as { id?: unknown } | null;
  if (typeof data?.id !== "number")
    throw new WordPressError("WordPress answered the image upload without a media id.", 201);
  await call(
    target,
    `/wp/v2/media/${data.id}`,
    { method: "POST", body: { alt_text: file.alt } },
    fetchFn,
  ).catch(() => undefined);
  return data.id;
}

/**
 * Deletes a media item the CMS uploaded and has since replaced (DELETE /wp/v2/media/{id}; media has
 * no trash, so force=true). Best effort: false when WordPress refuses or can't be reached, and the
 * old image just stays in the Media Library.
 */
export async function deleteMedia(
  target: WordPressTarget,
  mediaId: number,
  fetchFn: Fetch = fetch,
): Promise<boolean> {
  try {
    const response = await call(
      target,
      `/wp/v2/media/${mediaId}?force=true`,
      { method: "DELETE" },
      fetchFn,
    );
    await response.body?.cancel();
    return response.ok || response.status === 404;
  } catch {
    return false;
  }
}

/** What an update sends: everything but the status and slug, which stay as WordPress has them. */
export function forUpdate(post: WordPressPayload): Omit<WordPressPayload, "status" | "slug"> {
  const rest: Partial<WordPressPayload> = { ...post };
  delete rest.status;
  delete rest.slug;
  return rest as Omit<WordPressPayload, "status" | "slug">;
}

/** The post and fields with the uploaded image as featured image and (custom post types) banner. */
export function withImage(
  post: WordPressPayload,
  fields: WordPressFields,
  mediaId: number | null,
  postType: string,
): { post: WordPressPayload; fields: WordPressFields } {
  if (mediaId === null) return { post, fields };
  return {
    post: { ...post, featured_media: mediaId },
    fields: postType === "posts" ? fields : { ...fields, blog_banner_image: mediaId },
  };
}
