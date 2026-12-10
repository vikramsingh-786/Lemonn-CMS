import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AppShell } from "@/components/layout/app-shell";
import { Badge } from "@/components/ui/badge";
import { listTestPages } from "@/features/articles/store";
import { formatIst } from "@/features/dashboard/format";
import { requireUser } from "@/lib/auth";

export const metadata: Metadata = { title: "News (test) · Lemonn Newsroom" };

/** The test-published stories, newest first, laid out like a news listing. */
async function NewsList() {
  await requireUser("/news");
  const stories = await listTestPages();
  if (stories.length === 0)
    return (
      <p className="rounded-2xl bg-muted px-4 py-6 text-center text-sm text-muted-foreground">
        Nothing here yet. Open an article and press <strong>Test publish</strong> to see how it will
        look.
      </p>
    );
  return (
    <ul className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
      {stories.map((s) => (
        <li key={s.id}>
          <Link
            href={`/news/${s.slug}`}
            className="surface-raised group flex h-full flex-col overflow-hidden rounded-lg border border-border bg-card transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            {s.imageVersion ? (
              // eslint-disable-next-line @next/next/no-img-element -- served by our own API, signed-in only
              <img
                src={`/api/articles/${s.id}/image?v=${encodeURIComponent(s.imageVersion)}`}
                alt=""
                className="aspect-[1200/630] w-full object-cover"
              />
            ) : (
              <div className="grid aspect-[1200/630] w-full place-items-center bg-muted text-xs text-muted-foreground">
                No banner image yet
              </div>
            )}
            <div className="flex flex-1 flex-col gap-2 p-4">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <Badge variant="outline">{s.category}</Badge>
                {s.status !== "ready" && <Badge variant="warning">Not approved</Badge>}
              </div>
              <h2 className="line-clamp-3 font-display text-lg leading-snug font-semibold tracking-tight group-hover:underline">
                {s.headline}
              </h2>
              <p className="line-clamp-3 text-sm text-muted-foreground">{s.summary}</p>
              <p className="mt-auto pt-2 text-xs text-muted-foreground">
                Test published {formatIst(s.publishedAt)}
              </p>
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export default function NewsPage() {
  return (
    <AppShell>
      <div>
        <Badge variant="warning">Test pages · only signed-in CMS users see these</Badge>
        <h1 className="mt-3 font-display text-3xl font-semibold tracking-tight sm:text-4xl">
          News
        </h1>
        <p className="mt-2 max-w-2xl text-sm text-muted-foreground sm:text-base">
          How stories will look on the website, before anything goes to WordPress. Each page shows
          the article&apos;s latest saved text and banner. Add or remove a story with Test publish
          in the article editor.
        </p>
      </div>
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading stories…</p>}>
        <NewsList />
      </Suspense>
    </AppShell>
  );
}
