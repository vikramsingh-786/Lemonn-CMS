import type { Metadata } from "next";
import Link from "next/link";
import { DatabaseZap, RotateCw } from "lucide-react";
import { BrandMark } from "@/components/layout/brand";
import { ThemeToggle } from "@/components/layout/theme-toggle";
import { buttonVariants } from "@/components/ui/button";

export const metadata: Metadata = { title: "Newsroom unavailable · Lemonn Newsroom" };

/**
 * Where pages send a signed-in editor while the database can't be used (auth.ts): e.g. Neon has
 * suspended it for a used-up Free plan quota. Needs no database itself. Nothing is lost: the data
 * waits, and the background ticks pick up again by themselves once the database is back.
 */
export default function Unavailable() {
  return (
    <main className="relative flex min-h-dvh items-center justify-center px-4 py-16">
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
        <DatabaseZap aria-hidden className="mx-auto mt-8 size-12 text-primary" />
        <h1 className="mt-3 font-display text-2xl font-semibold tracking-tight">
          The newsroom&apos;s database is unavailable
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          The CMS can&apos;t reach its database right now. Most often its hosting plan&apos;s
          monthly limit (Neon) is used up; an admin can check the Neon console. Nothing is lost:
          articles and runs are kept, and research runs, Telegram and publishing pick up again by
          themselves once the database is back.
        </p>
        <div className="mt-6 flex justify-center">
          <Link href="/" className={buttonVariants()}>
            <RotateCw aria-hidden />
            Try again
          </Link>
        </div>
      </div>
    </main>
  );
}
