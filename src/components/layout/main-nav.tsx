"use client";

import { Suspense } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { NAV_ITEMS, isCurrent } from "@/components/layout/nav";
import { cn } from "@/lib/utils";

type LinksProps = {
  pillClassName: string;
  /** The links this account sees (navHrefsFor its role). */
  hrefs: readonly string[];
};

/** The header's nav pills; the current page is marked from the URL. */
export function MainNavLinks(props: LinksProps) {
  // The current page streams in (usePathname is request data); until then nothing is marked.
  return (
    <Suspense fallback={<Links pathname="" {...props} />}>
      <CurrentLinks {...props} />
    </Suspense>
  );
}

function CurrentLinks(props: LinksProps) {
  return <Links pathname={usePathname()} {...props} />;
}

function Links({ pathname, pillClassName, hrefs }: LinksProps & { pathname: string }) {
  return (
    <ul className="flex gap-2">
      {NAV_ITEMS.filter((i) => hrefs.includes(i.href)).map(({ label, href, icon: Icon }) => {
        const current = isCurrent(href, pathname);
        return (
          <li key={label}>
            <Link
              href={href}
              aria-current={current ? "page" : undefined}
              title={label}
              className={cn(
                pillClassName,
                // Labels show from laptop width; narrower screens get icon-only pills, named on hover.
                "text-sm whitespace-nowrap lg:pr-4 text-muted-foreground hover:text-foreground aria-[current=page]:text-foreground",
              )}
            >
              <span
                className={cn(
                  "pill-raised grid size-8 place-items-center rounded-full",
                  current ? "bg-primary text-primary-foreground" : "bg-muted",
                )}
              >
                <Icon aria-hidden className="size-4" />
              </span>
              <span className="hidden lg:inline">{label}</span>
              <span className="sr-only lg:hidden">{label}</span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
