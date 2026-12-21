import type { Metadata } from "next";
import { Suspense } from "react";
import { AppShell } from "@/components/layout/app-shell";
import {
  publisherLastBlocked,
  publisherLastSeen,
  viaPublisher,
} from "@/features/articles/autopilot";
import { getAutopilot } from "@/features/articles/autopilot-settings";
import { backgroundStatus } from "@/features/research/background";
import { telegramConfig, wordpressConfig } from "@/lib/env";
import { requireUser } from "@/lib/auth";
import { can } from "@/lib/roles";
import { ScheduleCard } from "../background-cards";
import { SettingsTabs } from "../settings-tabs";
import { AutopilotCard } from "./autopilot-card";

/** When the Mac publisher last called, and whether it's away (not heard from for 10 minutes). */
async function publisherStatus() {
  const lastSeen = await publisherLastSeen();
  const blocked = await publisherLastBlocked();
  const cutOff = !!blocked && Date.now() - Date.parse(blocked) < 10 * 60_000;
  const away = cutOff || !lastSeen || Date.now() - Date.parse(lastSeen) > 10 * 60_000;
  return { lastSeen, away, cutOff };
}

export const metadata: Metadata = { title: "Schedule · Lemonn Newsroom" };

async function Schedule() {
  const me = await requireUser("/settings/schedule");
  if (!can(me.role, "runs:manage"))
    return (
      <p role="alert" className="rounded-2xl bg-muted px-4 py-3 text-sm text-muted-foreground">
        Only admins can see the research schedule.
      </p>
    );
  const config = wordpressConfig();
  const telegram = telegramConfig();
  return (
    <div className="flex flex-col gap-4">
      <AutopilotCard
        setting={await getAutopilot()}
        wordpress={{
          canSend: !!config && config.sendFrom === "server" && !!config.credentials,
          publisher: viaPublisher() ? await publisherStatus() : null,
          postStatus: config?.status ?? "draft",
          dryRun: config?.dryRun ?? false,
        }}
        telegram={{ configured: !!telegram, chats: telegram?.chatIds.length ?? 0 }}
      />
      <ScheduleCard status={await backgroundStatus()} />
    </div>
  );
}

/** When research runs by itself, and whether the background trigger is calling. */
export default function SchedulePage() {
  return (
    <AppShell>
      <SettingsTabs active="/settings/schedule" />
      <div>
        <h1 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">Schedule</h1>
        <p className="mt-2 max-w-2xl text-sm text-muted-foreground sm:text-base">
          When research runs by itself, whether its drafts are published by themselves, and whether
          the background trigger that moves runs along is working.
        </p>
      </div>
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading schedule…</p>}>
        <Schedule />
      </Suspense>
    </AppShell>
  );
}
