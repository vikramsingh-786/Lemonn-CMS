import type { Metadata } from "next";
import { Suspense } from "react";
import { AppShell } from "@/components/layout/app-shell";
import { backgroundStatus } from "@/features/research/background";
import { requireUser } from "@/lib/auth";
import { can } from "@/lib/roles";
import { ScheduleCard } from "../background-cards";
import { SettingsTabs } from "../settings-tabs";

export const metadata: Metadata = { title: "Schedule · Lemonn Newsroom" };

async function Schedule() {
  const me = await requireUser("/settings/schedule");
  if (!can(me.role, "runs:manage"))
    return (
      <p role="alert" className="rounded-2xl bg-muted px-4 py-3 text-sm text-muted-foreground">
        Only admins can see the research schedule.
      </p>
    );
  return <ScheduleCard status={await backgroundStatus()} />;
}

/** When research runs by itself, and whether the background trigger is calling. */
export default function SchedulePage() {
  return (
    <AppShell>
      <SettingsTabs active="/settings/schedule" />
      <div>
        <h1 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">Schedule</h1>
        <p className="mt-2 max-w-2xl text-sm text-muted-foreground sm:text-base">
          When research runs by itself, and whether the background trigger that moves runs along is
          working.
        </p>
      </div>
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading schedule…</p>}>
        <Schedule />
      </Suspense>
    </AppShell>
  );
}
