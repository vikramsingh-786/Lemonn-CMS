"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { sendTestRun } from "./actions";

/** Trying the flow with a test run (the bot connects itself: ensureTelegramWebhook). */
export function AutopilotActions({ telegramReady }: { telegramReady: boolean }) {
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function test() {
    if (
      !window.confirm(
        "Send a test run? Three sample [TEST] drafts, made with no AI or search calls. Chosen ones go to WordPress like real articles (live when WORDPRESS_POST_STATUS=publish): delete them there after the test.",
      )
    )
      return;
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const result = await sendTestRun().catch(() => ({
        error: "Couldn't make the test run. Try again.",
        notice: undefined,
      }));
      if (result.error) setError(result.error);
      else setNotice(result.notice ?? null);
    });
  }

  if (!telegramReady) return null;
  return (
    <div className="flex flex-col items-start gap-2">
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" disabled={pending} onClick={test}>
          Send a test run
        </Button>
      </div>
      {pending && <p className="text-xs text-muted-foreground">Working…</p>}
      {notice && <p className="text-xs text-muted-foreground">{notice}</p>}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
