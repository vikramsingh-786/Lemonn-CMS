import { connection } from "next/server";
import { requireApi } from "@/lib/auth";
import { caseFromRun } from "@/features/research/gold";
import { getRun, loadEvidence } from "@/features/research/run-store";
import type { ApiErrorBody } from "@/features/research/types";

/**
 * One checked story of a run as a gold-set case (JSON download, admins only). The expected result
 * is the run's own: correct it to the truth before adding the file to tests/gold/cases/.
 */
export async function GET(request: Request, ctx: RouteContext<"/api/research/[runId]/gold">) {
  const auth = await requireApi("runs:manage");
  if (auth.denied) return auth.denied;
  await connection();
  const { runId } = await ctx.params;
  const candidateId = new URL(request.url).searchParams.get("candidate") ?? "";
  const fail = (status: number, code: ApiErrorBody["error"]["code"], message: string) =>
    Response.json({ error: { code, message, retryable: false } } satisfies ApiErrorBody, {
      status,
      headers: { "Cache-Control": "no-store" },
    });
  const run = await getRun(runId);
  const c = run?.candidates.find((x) => x.id === candidateId);
  if (!run || !c) return fail(404, "not_found", "Story not found in this run.");
  const gold = caseFromRun(
    c,
    await loadEvidence(runId),
    `run ${runId}, story ${c.id}, exported ${new Date().toISOString().slice(0, 10)}`,
  );
  if (!gold) return fail(409, "invalid_request", "This story has no stored evidence to replay.");
  return new Response(`${JSON.stringify(gold, null, 2)}\n`, {
    headers: {
      "Content-Type": "application/json",
      "Content-Disposition": `attachment; filename="${gold.id}.json"`,
      "Cache-Control": "no-store",
    },
  });
}
