import { ownerBlock, stepOnce } from "@/features/research/pipeline";
import { requireApi } from "@/lib/auth";
import { getRun } from "@/features/research/run-store";
import type { ApiErrorBody } from "@/features/research/types";
import { serverEnv, workerEnv } from "@/lib/env";

/** One step may take this long (Vercel Fluid compute allows up to 300 s on every plan). */
export const maxDuration = 300;

function error(
  status: number,
  code: ApiErrorBody["error"]["code"],
  message: string,
  retryable = false,
) {
  const body: ApiErrorBody = { error: { code, message, retryable } };
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

/**
 * Runs the next bounded step of a research run and returns the saved snapshot. The dashboard calls
 * this in a loop until the run is completed or failed. 409 while another request holds the run,
 * when this step's result was discarded (the run was stopped or taken over meanwhile), or when the
 * background worker drives runs (RESEARCH_DRIVER=worker): the page then only shows progress.
 */
export async function POST(_request: Request, ctx: RouteContext<"/api/research/[runId]/step">) {
  const auth = await requireApi("research:run");
  if (auth.denied) return auth.denied;
  const { runId } = await ctx.params;
  const owned = await getRun(runId);
  if (!owned) return error(404, "not_found", "Research run not found.");
  // Before taking the lock, so another account can never hold the owner's run.
  const blocked = ownerBlock(owned, auth.user, "continue");
  if (blocked) return error(403, "forbidden", blocked);
  if (workerEnv().RESEARCH_DRIVER === "worker")
    return error(
      409,
      "busy",
      "The background worker runs this research; this page shows it.",
      true,
    );
  let result;
  try {
    result = await stepOnce(runId, serverEnv());
  } catch (e) {
    console.error("research step could not be saved", runId, e);
    return error(
      500,
      "internal_error",
      "Could not save this step's progress; it will be retried.",
      true,
    );
  }
  switch (result.status) {
    case "done":
      return Response.json(result.run, { headers: { "Cache-Control": "no-store" } });
    case "not_found":
      return error(404, "not_found", "Research run not found.");
    case "busy":
      return error(409, "busy", "This run is being worked on; try again shortly.", true);
    case "discarded":
      return error(
        409,
        "busy",
        "This run was stopped or taken over while this step ran; its result was discarded.",
        true,
      );
  }
}
