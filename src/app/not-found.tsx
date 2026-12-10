import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, FileText, Rows3 } from "lucide-react";
import { BrandMark } from "@/components/layout/brand";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import { buttonVariants } from "@/components/ui/button";

export const metadata: Metadata = { title: "Page not found · Lemonn Newsroom" };

/**
 * Any address that doesn't exist, and an article or research run that isn't there (a wrong link,
 * or a run removed by cleanup): what happened and where to go instead.
 */
export default function NotFound() {
  return (
    <main className="relative flex min-h-dvh items-center justify-center px-4 py-16">
      {/* Same toggle as the app header (this page has no header). */}
      <div className="absolute top-3 right-3 sm:top-5 sm:right-5">
        <ThemeToggle />
      </div>
      <div className="surface-raised w-full max-w-lg rounded-lg border border-border bg-card p-6 text-center sm:p-8">
        <div className="flex items-center justify-center gap-3">
          <BrandMark />
          <div className="text-left leading-tight">
            <p className="font-display text-lg font-semibold tracking-tight">Lemonn Newsroom</p>
            <p className="text-xs text-muted-foreground">Financial News CMS</p>
          </div>
        </div>
        <p
          aria-hidden
          className="mt-8 font-display text-7xl font-bold tracking-tight text-primary tabular-nums"
        >
          404
        </p>
        <h1 className="mt-3 font-display text-2xl font-semibold tracking-tight">Page not found</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          This address doesn&apos;t exist. If it was an article or a research run, the link may be
          wrong, or the run was removed when old runs were cleaned up.
        </p>
        <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:justify-center">
          <Link href="/" className={buttonVariants()}>
            <ArrowLeft aria-hidden />
            Dashboard
          </Link>
          <Link href="/articles" className={buttonVariants({ variant: "outline" })}>
            <FileText aria-hidden />
            Articles
          </Link>
          <Link href="/runs" className={buttonVariants({ variant: "outline" })}>
            <Rows3 aria-hidden />
            Research runs
          </Link>
        </div>
      </div>
    </main>
  );
}
