import { fixArticle } from "@/features/articles/fix";
import type { ArticleFixResponse } from "@/features/articles/types";
import { requireApi } from "@/lib/auth";

/** Fix with AI: its own 115 s budget (fix.ts), so it ends before this limit and never 504s. */
export const maxDuration = 150;

const NO_STORE = { "Cache-Control": "no-store" };
const CODE = {
  400: "invalid_request",
  404: "not_found",
  422: "invalid_request",
  502: "upstream_error",
  503: "not_configured",
} as const;

/** "Fix with AI": the article's text with its failing checks fixed, not saved. Editors and admins. */
export async function POST(request: Request, ctx: RouteContext<"/api/articles/[id]/fix">) {
  const auth = await requireApi("articles:edit");
  if (auth.denied) return auth.denied;
  const { id } = await ctx.params;
  const result = await fixArticle(id, await request.json().catch(() => null));
  if (result.ok) {
    const body: ArticleFixResponse = {
      fields: result.fields,
      checks: result.checks,
      fixed: result.fixed,
      remaining: result.remaining,
    };
    return Response.json(body, { headers: NO_STORE });
  }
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
