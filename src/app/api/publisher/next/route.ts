import { connection } from "next/server";
import { nextForPublisher, publisherSeen } from "@/features/articles/autopilot";
import { prepareWordPressSend } from "@/features/articles/store";
import { publisherAuthorized } from "@/lib/cron-auth";
import { db } from "@/lib/db";
import { publisherToken, wordpressConfig } from "@/lib/env";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * The Mac publisher (scripts/publisher.ts) asks for the next article to send to WordPress: the
 * post, its ACF fields and its banner's bytes (base64), as for a browser send but without the
 * WordPress login (the Mac has its own). { waitMs }: one is ready but must wait for the 5-minute
 * gap; { idle: true }: nothing to send. Every call counts as the publisher being on.
 */
export async function POST(request: Request) {
  await connection();
  if (!publisherAuthorized(request, publisherToken())) return new Response(null, { status: 401 });
  await publisherSeen();
  // Where WordPress is, every time: the publisher's install check tries it with nothing to send.
  const wordpressUrl = wordpressConfig()?.url ?? null;
  const job = await nextForPublisher();
  if (!job) return Response.json({ idle: true, wordpressUrl }, { headers: NO_STORE });
  if (!("article" in job))
    return Response.json({ waitMs: job.waitMs, wordpressUrl }, { headers: NO_STORE });
  const { article, test } = job;
  const ready = await prepareWordPressSend(article.id, article.version, { asDraft: test });
  if (!ready.ok)
    return Response.json({ error: ready.message, status: ready.status }, { headers: NO_STORE });
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { login, ...prepared } = ready.prepared;
  let imageBase64: string | null = null;
  if (prepared.image && prepared.image.mediaId === null) {
    const row = await db().articleImage.findUnique({
      where: { articleId: article.id },
      select: { data: true },
    });
    imageBase64 = row ? Buffer.from(row.data).toString("base64") : null;
  }
  return Response.json(
    {
      wordpressUrl,
      job: {
        id: article.id,
        version: article.version,
        headline: article.headline,
        test,
        prepared,
        imageBase64,
      },
    },
    { headers: NO_STORE },
  );
}
