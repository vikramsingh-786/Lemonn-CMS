import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { listNews, type NewsItem } from "@/features/articles/news-data";
import { Banner, Crumbs, Meta, NewsFrame } from "@/features/articles/news-view";
import { requireUser } from "@/lib/auth";

export const metadata: Metadata = { title: "Lemonn News (test) · Lemonn Newsroom" };

type Story = NewsItem;

/** The newest story, large on the left, as on the website. */
function Featured({ s }: { s: Story }) {
  return (
    <Link
      href={`/news/${s.slug}`}
      className="group flex flex-col gap-4 lg:col-span-2 lg:row-span-2"
    >
      <Banner banner={s.banner} alt={s.headline} className="aspect-[16/10] w-full rounded-2xl" />
      <div className="flex flex-col gap-2">
        <h2 className="text-2xl leading-snug font-bold tracking-tight group-hover:underline sm:text-[28px]">
          {s.headline}
        </h2>
        <p className="line-clamp-2 text-[15px] leading-relaxed text-neutral-600">{s.summary}</p>
        <Meta at={s.publishedAt} minutes={s.readMinutes} />
      </div>
    </Link>
  );
}

/** A story card in the grid. */
function Card({ s }: { s: Story }) {
  return (
    <Link href={`/news/${s.slug}`} className="group flex flex-col gap-3">
      <Banner banner={s.banner} alt={s.headline} className="aspect-[16/10] w-full rounded-xl" />
      <h3 className="line-clamp-3 text-[17px] leading-snug font-semibold group-hover:underline">
        {s.headline}
      </h3>
      <Meta at={s.publishedAt} minutes={s.readMinutes} />
    </Link>
  );
}

async function Stories() {
  await requireUser("/news");
  // Test-published articles first, then the filler stories (news-samples.ts).
  const stories = await listNews();
  if (stories.length === 0)
    return (
      <p className="rounded-2xl bg-neutral-100 px-6 py-10 text-center text-sm text-neutral-600">
        Nothing here yet. Open an article in the CMS and press <strong>Test publish</strong> to see
        how it will look.
      </p>
    );
  const [first, ...rest] = stories;
  return (
    <div className="flex flex-col gap-12">
      <div className="grid gap-x-6 gap-y-10 sm:grid-cols-2 lg:grid-cols-4">
        <Featured s={first!} />
        {rest.slice(0, 4).map((s) => (
          <Card key={s.key} s={s} />
        ))}
      </div>
      {rest.length > 4 && (
        <div className="grid gap-x-6 gap-y-10 border-t border-neutral-200 pt-10 sm:grid-cols-2 lg:grid-cols-4">
          {rest.slice(4).map((s) => (
            <Card key={s.key} s={s} />
          ))}
        </div>
      )}
    </div>
  );
}

export default function NewsPage() {
  return (
    <NewsFrame>
      <Crumbs />
      <h1 className="mt-4 text-4xl font-bold tracking-tight">Lemonn News</h1>
      <p className="mt-3 text-[15px] text-neutral-600">
        The latest updates from Lemonn, in reverse chronological order.
      </p>
      <div className="mt-10">
        <Suspense fallback={<p className="text-sm text-neutral-500">Loading stories…</p>}>
          <Stories />
        </Suspense>
      </div>
    </NewsFrame>
  );
}
