import Link from "next/link";
import { FileText } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { formatIst } from "@/features/dashboard/format";
import { SCHEDULE_NAME } from "@/features/research/schedule";
import { requireUser } from "@/lib/auth";
import { db } from "@/lib/db";

type RunCardRow = {
  id: string;
  createdAt: Date;
  startedBy: string | null;
  owner: string | null;
  drafts: number;
  articles: bigint;
  approved: bigint;
  sent: bigint;
};

/** Runs shown as cards: the newest ones that drafted something. */
const RUN_CARDS = 12;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * /articles: one card per recent research run that drafted stories, with what became of its
 * drafts and a button to its drafts (the run's page, where a draft is opened for editing).
 */
export async function RunCards() {
  // Its own Suspense boundary streams apart from the list's check, and the proxy only sees a cookie.
  await requireUser("/articles");
  // Only the fields shown: a run's data holds every story and draft.
  const rows = await db().$queryRaw<RunCardRow[]>`
    SELECT r.id, r."createdAt", r.data->>'startedBy' AS "startedBy", u.name AS owner,
      jsonb_array_length(r.data->'drafts') AS drafts,
      (SELECT count(*) FROM "Article" a WHERE a."runId" = r.id) AS articles,
      (SELECT count(*) FROM "Article" a WHERE a."runId" = r.id AND a.status = 'ready') AS approved,
      (SELECT count(*) FROM "Article" a WHERE a."runId" = r.id AND a."wpPostId" IS NOT NULL) AS sent
    FROM "ResearchRun" r LEFT JOIN "User" u ON u.id = r."createdById"
    WHERE jsonb_array_length(r.data->'drafts') > 0
    ORDER BY r."createdAt" DESC LIMIT ${RUN_CARDS}`;
  if (rows.length === 0) return null;
  return (
    <section aria-labelledby="run-cards" className="flex flex-col gap-3">
      <h2 id="run-cards" className="text-sm font-semibold">
        Drafts by research run
      </h2>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {rows.map((r) => {
          const by =
            r.owner ?? (r.startedBy === SCHEDULE_NAME ? "Scheduled" : (r.startedBy ?? "—"));
          const articles = Number(r.articles);
          return (
            <li
              key={r.id}
              className="surface-raised flex flex-col gap-3 rounded-lg border border-border bg-card p-4"
            >
              <div>
                <p className="font-medium">{formatIst(r.createdAt.toISOString())}</p>
                <p className="text-xs text-muted-foreground">{by}</p>
              </div>
              <p className="text-xs text-muted-foreground tabular-nums">
                {plural(r.drafts, "draft")} · {plural(articles, "article")}
                {articles > 0 &&
                  ` · ${Number(r.approved)} approved · ${Number(r.sent)} in WordPress`}
              </p>
              <Link
                href={`/research/${r.id}?from=articles#articles`}
                className={`${buttonVariants({ variant: "outline", size: "sm" })} w-fit`}
              >
                <FileText aria-hidden />
                Drafts ({r.drafts})
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
