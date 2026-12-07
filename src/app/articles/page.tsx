import type { Metadata } from "next";
import { Suspense } from "react";
import { AppShell } from "@/components/layout/app-shell";
import { ArticlesList } from "@/features/articles/articles-list";
import { listArticles } from "@/features/articles/store";
import { requireUser } from "@/lib/auth";
import { imageConfig, wordpressConfig } from "@/lib/env";
import { can } from "@/lib/roles";

export const metadata: Metadata = { title: "Articles · Lemonn Newsroom" };

async function Articles() {
  const user = await requireUser("/articles"); // checks the session itself (not only the proxy)
  return (
    <ArticlesList
      articles={await listArticles()}
      canPublish={can(user.role, "articles:publish")}
      wordpress={wordpressConfig()?.sendFrom ?? "not_configured"}
      canEdit={can(user.role, "articles:edit")}
      images={imageConfig() !== null}
    />
  );
}

export default function ArticlesPage() {
  return (
    <AppShell>
      <div>
        <h1 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">Articles</h1>
        <p className="mt-2 max-w-2xl text-sm text-muted-foreground sm:text-base">
          Drafts opened for editing, from every research run. An article is marked ready when it is
          checked and complete; admins then send approved articles to WordPress.
        </p>
      </div>
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading articles…</p>}>
        <Articles />
      </Suspense>
    </AppShell>
  );
}
