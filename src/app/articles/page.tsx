import type { Metadata } from "next";
import { Suspense } from "react";
import { AppShell } from "@/components/layout/app-shell";
import { ArticlesList } from "@/features/articles/articles-list";
import { isListFilter } from "@/features/articles/list-view";
import { RunCards } from "@/features/articles/run-cards";
import { listArticles } from "@/features/articles/store";
import { requireUser } from "@/lib/auth";
import { imageConfig, wordpressConfig, canMakeImages } from "@/lib/env";
import { can } from "@/lib/roles";

export const metadata: Metadata = { title: "Articles · Lemonn Newsroom" };

async function Articles({
  searchParams,
}: {
  searchParams: PageProps<"/articles">["searchParams"];
}) {
  const user = await requireUser("/articles"); // checks the session itself (not only the proxy)
  const images = imageConfig();
  // ?view= opens a filter (the dashboard cards link to them).
  const { view } = await searchParams;
  return (
    <ArticlesList
      key={typeof view === "string" ? view : "all"}
      initialFilter={typeof view === "string" && isListFilter(view) ? view : "all"}
      articles={await listArticles()}
      canPublish={can(user.role, "articles:publish")}
      wordpress={wordpressConfig()?.sendFrom ?? "not_configured"}
      canEdit={can(user.role, "articles:edit")}
      images={canMakeImages(images)}
      paidImages={images?.style !== "template"}
    />
  );
}

export default function ArticlesPage({ searchParams }: PageProps<"/articles">) {
  return (
    <AppShell>
      <div>
        <h1 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">Articles</h1>
        <p className="mt-2 max-w-2xl text-sm text-muted-foreground sm:text-base">
          Drafts opened for editing, from every research run. An editor approves an article when it
          is checked and complete; admins then send approved articles to WordPress.
        </p>
      </div>
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading runs…</p>}>
        <RunCards />
      </Suspense>
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading articles…</p>}>
        <Articles searchParams={searchParams} />
      </Suspense>
    </AppShell>
  );
}
