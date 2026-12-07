import { z } from "zod";
import { generateArticleImage, getArticleImage } from "@/features/articles/store";
import { requireApi } from "@/lib/auth";

/** Cloudflare usually answers in a few seconds; generateImage gives up at 60. */
export const maxDuration = 90;

const Body = z.object({ description: z.string().max(1900).optional() }).strict();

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
export async function POST(request: Request, ctx: RouteContext<"/api/articles/[id]/image">) {
  const auth = await requireApi("articles:edit");
  if (auth.denied) return auth.denied;
  const { id } = await ctx.params;
  // Optional: the editor's own picture description.
  const parsed = Body.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success)
    return Response.json(
      {
        error: {
          code: "invalid_request",
          message: "The picture description must be under 1,900 characters.",
          retryable: false,
        },
      },
      { status: 400, headers: NO_STORE },
    );
  const result = await generateArticleImage(id, auth.user.id, parsed.data.description);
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
