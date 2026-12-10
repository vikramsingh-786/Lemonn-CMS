import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, PenLine } from "lucide-react";
import { AppShell } from "@/components/layout/app-shell";
import { Badge } from "@/components/ui/badge";
import { getTestPage } from "@/features/articles/store";
import { formatIst } from "@/features/dashboard/format";
import { requireUser } from "@/lib/auth";
import { can } from "@/lib/roles";

export const metadata: Metadata = { title: "News (test) · Lemonn Newsroom" };

/** Blocking route: an unknown slug answers with a real 404 before anything is streamed. */
export const instant = false;

/** The article's body as WordPress gets it, styled like a news page. */
const BODY =
  "text-[15px] leading-7 text-foreground [&_a]:underline [&_blockquote]:my-4 [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-4 [&_h2]:mt-8 [&_h2]:mb-3 [&_h2]:font-display [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:tracking-tight [&_h3]:mt-5 [&_h3]:mb-1.5 [&_h3]:text-base [&_h3]:font-semibold [&_li]:my-1 [&_ol]:my-4 [&_ol]:list-decimal [&_ol]:pl-6 [&_p]:my-4 [&_ul]:my-4 [&_ul]:list-disc [&_ul]:pl-6 [&_p:has(em:only-child)]:text-sm [&_p:has(em:only-child)]:text-muted-foreground";

export default async function NewsStoryPage({ params }: PageProps<"/news/[slug]">) {
  const { slug } = await params;
  const user = await requireUser(`/news/${slug}`);
  const page = await getTestPage(slug);
  if (!page) notFound();
  const { article, html, wordpressSlug } = page;

  return (
    <AppShell>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/news"
          className="inline-flex items-center gap-1.5 rounded text-sm text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          <ArrowLeft aria-hidden className="size-4" />
          News
        </Link>
        {can(user.role, "articles:edit") && (
          <Link
            href={`/articles/${article.id}`}
            className="inline-flex items-center gap-1.5 rounded text-sm font-medium hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <PenLine aria-hidden className="size-4" />
            Edit article
          </Link>
        )}
      </div>

      <p className="rounded-2xl bg-warning-soft px-4 py-3 text-sm text-warning">
        Test page: only signed-in CMS users can see it. Nothing here is on lemonn.co.in or in
        WordPress{article.status !== "ready" ? ", and the article is not approved yet" : ""}.
      </p>

      <article className="mx-auto flex w-full max-w-3xl flex-col gap-5">
        <header className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Badge variant="outline">{article.category}</Badge>
            <span className="text-muted-foreground">
              Test published {formatIst(article.testPage?.publishedAt ?? null)}
            </span>
          </div>
          <h1 className="font-display text-3xl leading-tight font-semibold tracking-tight sm:text-4xl">
            {article.headline}
          </h1>
          <p className="text-base text-muted-foreground sm:text-lg">{article.summary}</p>
        </header>

        {article.image ? (
          // eslint-disable-next-line @next/next/no-img-element -- served by our own API, signed-in only
          <img
            src={`/api/articles/${article.id}/image?v=${encodeURIComponent(article.image.createdAt)}`}
            alt={article.headline}
            className="aspect-[1200/630] w-full rounded-lg object-cover"
          />
        ) : (
          <div className="grid aspect-[1200/630] w-full place-items-center rounded-lg bg-muted text-sm text-muted-foreground">
            No banner image yet: approve the article and press Generate image.
          </div>
        )}

        {/* The same HTML WordPress receives: built from the escaped Markdown subset, never raw input. */}
        <div className={BODY} dangerouslySetInnerHTML={{ __html: html }} />

        {article.tags.length > 0 && (
          <div className="flex flex-wrap gap-2 border-t border-border pt-4">
            {article.tags.map((t) => (
              <Badge key={t} variant="neutral">
                {t}
              </Badge>
            ))}
          </div>
        )}
      </article>

      <section
        aria-labelledby="seo-heading"
        className="mx-auto w-full max-w-3xl rounded-lg border border-border bg-card p-5"
      >
        <h2 id="seo-heading" className="text-sm font-semibold">
          How it shows in Google search
        </h2>
        <div className="mt-3 flex flex-col gap-1">
          <p className="truncate text-xs text-muted-foreground">
            lemonn.co.in › news › {wordpressSlug}
          </p>
          <p className="text-lg leading-snug text-[#1a0dab] dark:text-[#8ab4f8]">
            {article.seoTitle || article.headline}
          </p>
          <p className="text-sm text-muted-foreground">{article.seoDescription}</p>
        </div>
        <p className="mt-3 text-xs text-muted-foreground">
          The website address shown is an example; WordPress sets the real one from the headline.
        </p>
      </section>
    </AppShell>
  );
}
