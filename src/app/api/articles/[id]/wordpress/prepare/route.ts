import { z } from "zod";
import { prepareWordPressSend } from "@/features/articles/store";
import { failureResponse, NO_STORE } from "@/features/articles/wordpress-http";
import { requireApi } from "@/lib/auth";

const body = z.object({ version: z.number().int().min(1) }).strict();

/**
 * Browser sending, step 1 (WORDPRESS_SEND_FROM=browser): checks the article can be sent and returns
 * the post, built here from the saved article, for the admin's browser to send. Admins only.
 */
export async function POST(
  request: Request,
  ctx: RouteContext<"/api/articles/[id]/wordpress/prepare">,
) {
  const auth = await requireApi("articles:publish");
  if (auth.denied) return auth.denied;
  const { id } = await ctx.params;
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return failureResponse(400, "Send the article's version.");
  const result = await prepareWordPressSend(id, parsed.data.version);
  return result.ok
    ? Response.json(result.prepared, { headers: NO_STORE })
    : failureResponse(result.status, result.message);
}
