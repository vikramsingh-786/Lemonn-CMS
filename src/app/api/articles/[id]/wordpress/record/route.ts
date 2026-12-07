import { z } from "zod";
import { recordWordPressSend } from "@/features/articles/store";
import { failureResponse, NO_STORE } from "@/features/articles/wordpress-http";
import { requireApi } from "@/lib/auth";

const body = z
  .object({
    version: z.number().int().min(1),
    existingId: z.number().int().positive().nullable(),
    result: z
      .object({
        postId: z.number().int().positive(),
        link: z.url({ protocol: /^https$/ }).max(2000),
        status: z.string().trim().min(1).max(40),
        created: z.boolean(),
        fieldsSaved: z.boolean().nullable().optional(),
        fieldsError: z.string().max(500).optional(),
      })
      .strict(),
    mediaId: z.number().int().positive().nullable().optional(),
  })
  .strict();

/**
 * Browser sending, step 2: records the post WordPress created or updated for the admin's browser
 * (id, link, status) with a "sent" history entry. Admins only.
 */
export async function POST(
  request: Request,
  ctx: RouteContext<"/api/articles/[id]/wordpress/record">,
) {
  const auth = await requireApi("articles:publish");
  if (auth.denied) return auth.denied;
  const { id } = await ctx.params;
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return failureResponse(400, "Send the version, the post id and its link.");
  const result = await recordWordPressSend(id, parsed.data, auth.user.id);
  return result.ok
    ? Response.json(result.article, { headers: NO_STORE })
    : failureResponse(result.status, result.message);
}
