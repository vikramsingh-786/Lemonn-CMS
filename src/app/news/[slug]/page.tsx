import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowRight, ChevronDown } from "lucide-react";
import { getNewsStory, listNews } from "@/features/articles/news-data";
import { Banner, Crumbs, Meta, NewsFrame } from "@/features/articles/news-view";
import { requireUser } from "@/lib/auth";
import { can } from "@/lib/roles";

export const metadata: Metadata = { title: "Lemonn News (test) · Lemonn Newsroom" };

/** Blocking route: an unknown slug answers with a real 404 before anything is streamed. */
export const instant = false;

/** The article body (the same HTML WordPress gets), styled like the website. */
const BODY =
  "text-[17px] leading-[1.75] text-neutral-800 [&_a]:text-blue-700 [&_a]:underline [&_blockquote]:my-6 [&_blockquote]:border-l-4 [&_blockquote]:border-neutral-200 [&_blockquote]:pl-5 [&_blockquote]:text-neutral-600 [&_h2]:mt-10 [&_h2]:mb-4 [&_h2]:text-2xl [&_h2]:font-bold [&_h2]:tracking-tight [&_h2]:text-neutral-900 [&_h3]:mt-7 [&_h3]:mb-3 [&_h3]:text-xl [&_h3]:font-semibold [&_h3]:text-neutral-900 [&_li]:my-2 [&_li]:pl-1 [&_ol]:my-5 [&_ol]:list-decimal [&_ol]:pl-6 [&_p]:my-5 [&_strong]:font-semibold [&_strong]:text-neutral-900 [&_ul]:my-5 [&_ul]:list-disc [&_ul]:pl-6";

export default async function NewsStoryPage({ params }: PageProps<"/news/[slug]">) {
  const { slug } = await params;
  const user = await requireUser(`/news/${slug}`);
  const story = await getNewsStory(slug);
  if (!story) notFound();
  // Other stories in the list's order: test-published articles first, then samples.
  const more = (await listNews()).filter((s) => s.slug !== story.slug).slice(0, 5);
  const editHref =
    story.articleId && can(user.role, "articles:edit") ? `/articles/${story.articleId}` : undefined;

  return (
    <NewsFrame editHref={editHref}>
      <div className="grid gap-14 lg:grid-cols-[minmax(0,1fr)_320px]">
        <article className="min-w-0">
          <Crumbs current={story.headline} />
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <span className="rounded-full bg-blue-50 px-3 py-1 text-xs font-medium text-blue-700">
              Lemonn News
            </span>
            <Meta
              at={story.publishedAt}
              minutes={story.readMinutes}
              className="text-sm text-neutral-500"
            />
            {!story.approved && (
              <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-medium text-amber-800">
                Not approved yet
              </span>
            )}
          </div>
          <h1 className="mt-5 text-3xl leading-[1.15] font-bold tracking-tight sm:text-[42px]">
            {story.headline}
          </h1>
          <p className="mt-5 text-lg leading-relaxed text-neutral-600 sm:text-xl">
            {story.summary}
          </p>
          <Banner
            banner={story.banner}
            alt={story.headline}
            className="mt-8 aspect-[1200/630] w-full rounded-2xl"
          />

          <div className={`mt-6 ${BODY}`} dangerouslySetInnerHTML={{ __html: story.html }} />

          <div className="mt-10 border-y border-neutral-200 py-6 text-sm leading-relaxed text-neutral-500">
            {/* Built from verification's records (or a fixed filler story) and escaped: never raw input. */}
            <div
              className="[&_a]:text-blue-700 [&_a]:underline [&_em]:not-italic"
              dangerouslySetInnerHTML={{ __html: story.sourceHtml }}
            />
            <p className="mt-3">{story.disclaimer}</p>
          </div>

          {story.faqs.length > 0 && (
            <section aria-labelledby="faqs" className="mt-10">
              <h2 id="faqs" className="text-2xl font-bold tracking-tight">
                FAQs
              </h2>
              <div className="mt-5 flex flex-col gap-3">
                {story.faqs.map((f) => (
                  <details key={f.question} className="group rounded-xl bg-neutral-100">
                    <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-6 py-5 text-[17px] font-semibold [&::-webkit-details-marker]:hidden">
                      {f.question}
                      <ChevronDown
                        aria-hidden
                        className="size-5 shrink-0 transition-transform group-open:rotate-180"
                      />
                    </summary>
                    <div
                      className="px-6 pb-5 text-[16px] leading-relaxed text-neutral-700 [&_p]:my-2"
                      dangerouslySetInnerHTML={{ __html: f.answerHtml }}
                    />
                  </details>
                ))}
              </div>
            </section>
          )}

          {story.tags.length > 0 && (
            <div className="mt-10 flex flex-wrap gap-2">
              {story.tags.map((t) => (
                <span
                  key={t}
                  className="rounded-full border border-neutral-200 px-3 py-1 text-xs text-neutral-600"
                >
                  {t}
                </span>
              ))}
            </div>
          )}

          <section className="mt-12 rounded-2xl border border-neutral-200 p-6">
            <h2 className="text-sm font-semibold text-neutral-500">
              How it shows in Google search
            </h2>
            <p className="mt-3 truncate text-xs text-neutral-500">
              lemonn.co.in › news › {story.wordpressSlug}
            </p>
            <p className="mt-1 text-lg leading-snug text-[#1a0dab]">
              {story.seoTitle || story.headline}
            </p>
            <p className="mt-1 text-sm text-neutral-600">{story.seoDescription}</p>
          </section>
        </article>

        <aside className="lg:pt-1">
          <h2 className="text-xl font-bold tracking-tight">More News</h2>
          {more.length === 0 ? (
            <p className="mt-4 text-sm text-neutral-500">No other test stories yet.</p>
          ) : (
            <ul className="mt-5 flex flex-col gap-5">
              {more.map((s) => (
                <li key={s.key}>
                  <Link href={`/news/${s.slug}`} className="group flex gap-3">
                    <Banner
                      banner={s.banner}
                      alt=""
                      className="aspect-[3/2] w-24 shrink-0 rounded-lg"
                    />
                    <div className="min-w-0">
                      <p className="line-clamp-2 text-sm leading-snug font-semibold group-hover:underline">
                        {s.headline}
                      </p>
                      <Meta
                        at={s.publishedAt}
                        minutes={s.readMinutes}
                        className="mt-1.5 text-xs text-neutral-500"
                      />
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          <Link
            href="/news"
            className="mt-6 inline-flex items-center gap-1 text-sm font-semibold text-blue-700 hover:underline"
          >
            View all news
            <ArrowRight aria-hidden className="size-4" />
          </Link>
        </aside>
      </div>
    </NewsFrame>
  );
}
