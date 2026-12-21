import { connection } from "next/server";
import { z } from "zod";
import { publisherResult, publisherSeen } from "@/features/articles/autopilot";
import { publisherAuthorized } from "@/lib/cron-auth";
import { publisherToken } from "@/lib/env";

const NO_STORE = { "Cache-Control": "no-store" };

const sent = z
  .object({
    id: z.uuid(),
    version: z.number().int().min(1),
    ok: z.literal(true),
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
const failed = z
  .object({
    id: z.uuid(),
    version: z.number().int().min(1),
    ok: z.literal(false),
    message: z.string().trim().min(1).max(1000),
    /** WordPress never answered (off the VPN, firewall): not a try, the article waits. */
    unreachable: z.literal(true).optional(),
  })
  .strict();

/**
 * The Mac publisher reports what WordPress answered: the post (recorded like a browser send, by
 * the Autopilot account) or why it failed (a try, held after three; not when WordPress couldn't be
 * reached at all: then the article waits and the chats are told). { trash: true }: the article
 * changed meanwhile, so the publisher removes the post it just made.
 */
export async function POST(request: Request) {
  await connection();
  if (!publisherAuthorized(request, publisherToken())) return new Response(null, { status: 401 });
  await publisherSeen();
  const parsed = z.union([sent, failed]).safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Bad report." }, { status: 400 });
  return Response.json(await publisherResult(parsed.data), { headers: NO_STORE });
}
