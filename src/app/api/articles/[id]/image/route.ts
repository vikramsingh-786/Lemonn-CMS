import { generateArticleImage, getArticleImage } from "@/features/articles/store";
import { requireApi } from "@/lib/auth";

/**
 * The story reader (up to 25 s) and Cloudflare (up to 60 s) plus the caption and saving; the store
 * keeps the first two within 100 s (IMAGE_DEADLINE_MS), so this limit is never the one that hits.
 */
export const maxDuration = 120;

const NO_STORE = { "Cache-Control": "no-store" };
const CODE = {
  404: "not_found",
  422: "invalid_request",
  502: "upstream_error",
  503: "not_configured",
} as const;

/** The article's banner image (any signed-in role). */
export async function GET(_request: Request, ctx: RouteContext<"/api/articles/[id]/image">) {
  const auth = await requireApi();
  if (auth.denied) return auth.denied;
  const { id } = await ctx.params;
  const image = await getArticleImage(id);
  if (!image) return new Response("Not found", { status: 404, headers: NO_STORE });
  return new Response(image.data, {
    headers: {
      "Content-Type": image.mimeType,
      // The URL carries ?v=<generated at>, so a regenerated image is a new URL.
      "Cache-Control": "private, max-age=86400",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

/** Generates (or regenerates) the banner image of a ready article. Editors and admins. */
export async function POST(_request: Request, ctx: RouteContext<"/api/articles/[id]/image">) {
  const auth = await requireApi("articles:edit");
  if (auth.denied) return auth.denied;
  const { id } = await ctx.params;
  const result = await generateArticleImage(id, auth.user.id);
  if (result.ok) return Response.json(result.article, { headers: NO_STORE });
  return Response.json(
    {
      error: {
        code: CODE[result.status],
        message: result.message,
        retryable: result.status === 502,
      },
    },
    { status: result.status, headers: NO_STORE },
  );
}
