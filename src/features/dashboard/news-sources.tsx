import Link from "next/link";
import { ChevronDown, ExternalLink } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import type { ConfiguredSource } from "@/features/research/types";

type NewsSourcesProps = {
  sources: readonly ConfiguredSource[];
  onToggle: (id: string, enabled: boolean) => void;
  disabled?: boolean;
  /** Admins get a link to change the defaults. */
  canManage?: boolean;
  /** The switches are shown (the section starts folded: most runs use the defaults). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  ref?: React.Ref<HTMLElement>;
};

function displayUrl(url: string) {
  const { host, pathname } = new URL(url);
  return (host.replace(/^www\./, "") + pathname).replace(/\/$/, "");
}

export function NewsSources({
  sources,
  onToggle,
  disabled,
  canManage,
  open = false,
  onOpenChange,
  ref,
}: NewsSourcesProps) {
  const enabled = sources.filter((s) => s.enabled).length;

  return (
    <section
      ref={ref}
      id="sources"
      aria-labelledby="sources-heading"
      className="scroll-mt-28 surface-raised rounded-lg border border-border bg-card"
    >
      <details
        open={open}
        onToggle={(e) => onOpenChange?.(e.currentTarget.open)}
        className="group/sources"
      >
        <summary className="flex cursor-pointer list-none items-start gap-3 rounded-lg px-5 py-4 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:px-6 sm:py-5 [&::-webkit-details-marker]:hidden">
          <div className="min-w-0 flex-1">
            <h2 id="sources-heading" className="font-display text-lg font-semibold tracking-tight">
              Sources for this run
            </h2>
            <p className="mt-1.5 max-w-prose text-sm text-muted-foreground">
              Discovery sources for recent stock-market and financial news. Only enabled sources are
              searched. Official evidence (NSE, BSE, SEBI, RBI…) is searched separately during
              verification.
            </p>
            <p className="mt-2 text-xs font-medium tabular-nums">
              {enabled} of {sources.length} on
            </p>
          </div>
          <ChevronDown
            aria-hidden
            className="mt-1 size-5 shrink-0 text-muted-foreground transition-transform group-open/sources:rotate-180"
          />
        </summary>
        <div className="border-t border-border">
          <ol className="divide-y divide-border">
            {sources.map((source, index) => (
              <li
                key={source.id}
                className="flex items-center gap-3 px-5 py-2.5 transition-colors hover:bg-muted/50 sm:gap-4 sm:px-6"
              >
                <span className="w-6 shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
                  {String(index + 1).padStart(2, "0")}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 text-sm font-medium">
                    <span className="truncate">{source.name}</span>
                    {source.paidSearch && (
                      <Badge variant="warning" className="shrink-0">
                        Paid search
                      </Badge>
                    )}
                  </p>
                  <a
                    href={source.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="group inline-flex max-w-full items-center gap-1 rounded font-mono text-xs text-muted-foreground hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                  >
                    <span className="truncate">{displayUrl(source.url)}</span>
                    <ExternalLink aria-hidden className="size-3 shrink-0" />
                    <span className="sr-only">(opens in a new tab)</span>
                  </a>
                  {source.note && (
                    <p className="mt-0.5 text-xs text-muted-foreground">{source.note}</p>
                  )}
                </div>
                <Badge
                  variant={source.enabled ? "success" : "neutral"}
                  className="hidden sm:inline-flex"
                >
                  <span
                    aria-hidden
                    className={`size-1.5 rounded-full ${source.enabled ? "bg-success" : "bg-muted-foreground"}`}
                  />
                  {source.enabled ? "Enabled" : "Disabled"}
                </Badge>
                <Switch
                  checked={source.enabled}
                  onCheckedChange={(value) => onToggle(source.id, value)}
                  aria-label={`Use ${source.name} for research`}
                  disabled={disabled}
                />
              </li>
            ))}
          </ol>

          <p className="border-t border-border px-5 py-3 text-xs text-muted-foreground sm:px-6">
            Switches start from the defaults an admin chose and apply only to runs started from this
            page; they reset when the page reloads. Scheduled runs always use the defaults.{" "}
            {canManage && (
              <Link
                href="/admin/sources"
                className="font-medium text-foreground underline-offset-2 hover:underline"
              >
                Change the defaults
              </Link>
            )}
          </p>
        </div>
      </details>
    </section>
  );
}
