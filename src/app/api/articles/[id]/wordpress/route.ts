import { z } from "zod";
import { sendToWordPress } from "@/features/articles/store";
import { requireApi } from "@/lib/auth";

const NO_STORE = { "Cache-Control": "no-store" };
const CODE = {
  404: "not_found",
  409: "conflict",
  422: "invalid_request",
  502: "upstream_error",
  503: "not_configured",
} as const;
const body = z.object({ version: z.number().int().min(1) }).strict();

/** Sends a ready article to WordPress (creates its post, or updates it). Admins only. */
export async function POST(request: Request, ctx: RouteContext<"/api/articles/[id]/wordpress">) {
  const auth = await requireApi("articles:publish");
  if (auth.denied) return auth.denied;
  const { id } = await ctx.params;
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return Response.json(
      {
        error: {
          code: "invalid_request",
          message: "Send the article's version.",
          retryable: false,
        },
      },
      { status: 400, headers: NO_STORE },
    );
  const result = await sendToWordPress(id, parsed.data.version, auth.user.id);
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
