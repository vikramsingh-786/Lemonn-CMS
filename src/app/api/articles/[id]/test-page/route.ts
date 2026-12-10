import { z } from "zod";
import { setTestPage } from "@/features/articles/store";
import { requireApi } from "@/lib/auth";

const NO_STORE = { "Cache-Control": "no-store" };
const schema = z.object({ on: z.boolean() }).strict();

/**
 * Shows the article on the CMS's test pages (/news) or takes it off ({"on": false}). Editors and
 * admins; nothing is sent to WordPress.
 */
export async function POST(request: Request, ctx: RouteContext<"/api/articles/[id]/test-page">) {
  const auth = await requireApi("articles:edit");
  if (auth.denied) return auth.denied;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return Response.json(
      { error: { code: "invalid_request", message: "Invalid request.", retryable: false } },
      { status: 400, headers: NO_STORE },
    );
  const { id } = await ctx.params;
  const result = await setTestPage(id, parsed.data.on, auth.user.id);
  if (result.ok) return Response.json(result.article, { headers: NO_STORE });
  return Response.json(
    {
      error: {
        code: result.status === 404 ? "not_found" : "invalid_request",
        message: result.message,
        retryable: false,
      },
    },
    { status: result.status, headers: NO_STORE },
  );
}
