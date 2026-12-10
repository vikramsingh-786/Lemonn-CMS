import Link from "next/link";
import { ChevronRight } from "lucide-react";
import type { NewsBanner } from "./news-data";
import { timeAgo } from "./news-format";

/**
 * The website's look for the CMS's news test pages: white, whatever the CMS theme, with the
 * website's type and spacing. Only the stories are styled like the site; the header is not.
 */
export function NewsFrame({
  children,
  editHref,
}: {
  children: React.ReactNode;
  /** The article's editor, on a story page. */
  editHref?: string;
}) {
  return (
    <div className="min-h-screen bg-white text-neutral-900 [color-scheme:light]">
      <div className="border-b border-amber-200 bg-amber-50 px-6 py-2 text-center text-xs text-amber-900">
        Test preview: only signed-in CMS users can see this; it is not on lemonn.co.in.{" "}
        <Link href={editHref ?? "/articles"} className="font-semibold underline underline-offset-2">
          {editHref ? "Edit this article" : "Back to the CMS"}
        </Link>
      </div>
      <main className="mx-auto w-full max-w-[1280px] px-5 pt-10 pb-20 sm:px-8 lg:pt-14">
        {children}
      </main>
    </div>
  );
}

/** Home › Lemonn News › …, like the site. */
export function Crumbs({ current }: { current?: string }) {
  return (
    <nav
      aria-label="Breadcrumb"
      className="flex min-w-0 items-center gap-2 text-sm text-neutral-600"
    >
      <Link href="/" className="hover:text-neutral-900">
        Home
      </Link>
      <ChevronRight aria-hidden className="size-3.5 shrink-0" />
      {current ? (
        <>
          <Link href="/news" className="hover:text-neutral-900">
            Lemonn News
          </Link>
          <ChevronRight aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate font-semibold text-neutral-800">{current}</span>
        </>
      ) : (
        <span className="font-semibold text-neutral-800">Lemonn News</span>
      )}
    </nav>
  );
}

/** "8 hours ago · 3 min read". */
export function Meta({
  at,
  minutes,
  className,
}: {
  at: string;
  minutes: number;
  className?: string;
}) {
  return (
    <p className={className ?? "text-xs text-neutral-500"}>
      {timeAgo(at)} · {minutes} min read
    </p>
  );
}

/** The banner: the generated picture, a sample's drawn one, or a quiet placeholder until one exists. */
export function Banner({
  banner,
  alt,
  className,
}: {
  banner: NewsBanner;
  alt: string;
  className: string;
}) {
  if (!banner)
    return (
      <div
        className={`${className} grid place-items-center bg-neutral-100 text-xs text-neutral-500`}
      >
        No banner image yet
      </div>
    );
  if (banner.kind === "sample")
    return (
      <div
        role="img"
        aria-label={alt}
        className={`${className} relative flex items-end justify-center overflow-hidden [container-type:inline-size]`}
        style={{ backgroundImage: `linear-gradient(160deg, ${banner.from}, ${banner.to})` }}
      >
        <span className="px-4 pb-[6%] text-center text-[clamp(14px,3.2cqw,30px)] font-bold text-white drop-shadow">
          {banner.caption}
        </span>
      </div>
    );
  return (
    // eslint-disable-next-line @next/next/no-img-element -- served by our own API, signed-in only
    <img
      src={`/api/articles/${banner.articleId}/image?v=${encodeURIComponent(banner.version)}`}
      alt={alt}
      className={`${className} object-cover`}
    />
  );
}
