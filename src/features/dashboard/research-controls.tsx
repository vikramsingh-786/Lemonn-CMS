import { ArrowRight, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { CancelResearch } from "./cancel-research";
import type { ResearchStatus } from "./data";

type ResearchControlsProps = {
  status: ResearchStatus;
  enabledSources: number;
  onResearch: () => void;
  /** Present while the run can be cancelled by this account: stops it (after a confirmation). */
  onCancel?: () => void;
  /** This page is driving the run (it only moves while the page stays open). */
  driving?: boolean;
  /** The background worker carries runs on with the page closed; the next scheduled run. */
  background?: { worker: boolean; nextRun: string | null };
  /** The role can't run research: show who can, instead of the button. */
  readOnly?: boolean;
  /** All sources, on or off: shown as "8 of 8 sources" beside the button. */
  totalSources?: number;
  /** Opens the source switches for this run. */
  onChangeSources?: () => void;
  className?: string;
};

function researchHint(enabledSources: number): string {
  return enabledSources === 0
    ? "Enable at least one source to research."
    : "Discover → rank → verify → draft.";
}

export function ResearchControls({
  status,
  enabledSources,
  onResearch,
  onCancel,
  readOnly = false,
  driving = false,
  background,
  totalSources,
  onChangeSources,
  className,
}: ResearchControlsProps) {
  const running = status === "running";
  if (readOnly)
    return (
      <p
        className={cn(
          "max-w-xs rounded-2xl bg-muted px-4 py-3 text-sm text-muted-foreground",
          className,
        )}
      >
        Read-only access. Team members and admins run research; ask an admin for access.
      </p>
    );

  return (
    <div className={cn("flex flex-col items-start gap-5 sm:items-end", className)}>
      <Button
        size="lg"
        eyebrow={running ? "Please wait" : "Last 24 hours"}
        className="min-w-60 text-lg"
        onClick={onResearch}
        disabled={running || enabledSources === 0}
        aria-busy={running}
      >
        {running ? (
          <>
            <LoaderCircle aria-hidden className="animate-spin" />
            Researching...
          </>
        ) : (
          <>
            Research News
            <ArrowRight aria-hidden />
          </>
        )}
      </Button>
      {onCancel && <CancelResearch onCancel={onCancel} />}
      {driving ? (
        <p className="max-w-xs text-xs text-muted-foreground sm:text-right">
          {background?.worker
            ? "You can close this page: the background worker carries the research on."
            : "Keep this page open: research moves only while it is open. Opening a draft pauses it until you come back."}
        </p>
      ) : (
        !onCancel && <p className="text-xs text-muted-foreground">{researchHint(enabledSources)}</p>
      )}
      {!running && totalSources !== undefined && onChangeSources && (
        <p className="text-xs text-muted-foreground tabular-nums">
          {enabledSources} of {totalSources} sources on ·{" "}
          <button
            type="button"
            onClick={onChangeSources}
            className="rounded font-medium text-foreground underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            Change for this run
          </button>
        </p>
      )}
      {!running && background?.nextRun && (
        <p className="text-xs text-muted-foreground">
          Next scheduled run: <span className="tabular-nums">{background.nextRun}</span>
        </p>
      )}
    </div>
  );
}
