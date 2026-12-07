import { z } from "zod";
import { sendToWordPress } from "@/features/articles/store";
import { failureResponse, NO_STORE } from "@/features/articles/wordpress-http";
import { requireApi } from "@/lib/auth";

const body = z.object({ version: z.number().int().min(1) }).strict();

/** Sends a ready article to WordPress from the server (WORDPRESS_SEND_FROM=server). Admins only. */
export async function POST(request: Request, ctx: RouteContext<"/api/articles/[id]/wordpress">) {
  const auth = await requireApi("articles:publish");
  if (auth.denied) return auth.denied;
  const { id } = await ctx.params;
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return failureResponse(400, "Send the article's version.");
  const result = await sendToWordPress(id, parsed.data.version, auth.user.id);
  return result.ok
    ? Response.json(result.article, { headers: NO_STORE })
    : failureResponse(result.status, result.message);
}
