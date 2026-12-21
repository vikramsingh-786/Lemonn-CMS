"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import type { AutopilotMode } from "@/features/articles/autopilot-settings";
import { connectTelegram, sendTestRun, switchAutopilot } from "./actions";

type Choice = "off" | AutopilotMode;
const LABEL: Record<Choice, string> = {
  off: "Off",
  all: "All drafts",
  telegram: "Chosen on Telegram",
};
const CONFIRM: Partial<Record<Choice, string>> = {
  all: "Publish every draft of the next research runs to the website with no editor review?",
  telegram:
    "Publish the drafts chosen on Telegram to the website with no editor review? The bot sends each run's drafts as a numbered list.",
};

/** Off, every draft, or the drafts chosen on Telegram; and connecting the Telegram bot. */
export function AutopilotToggle({
  current,
  telegramReady,
}: {
  current: Choice;
  telegramReady: boolean;
}) {
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function choose(choice: Choice) {
    if (choice === current) return;
    const question = CONFIRM[choice];
    if (question && !window.confirm(question)) return;
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const result = await switchAutopilot(choice).catch(() => ({
        error: "Couldn't save. Try again.",
      }));
      if (result.error) setError(result.error);
    });
  }

  function connect() {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const result = await connectTelegram().catch(() => ({ error: "Couldn't reach Telegram." }));
      if (result.error) setError(result.error);
      else setNotice("Connected: send /start to the bot to check.");
    });
  }

  function test() {
    if (
      !window.confirm(
        "Send a test run? Three sample [TEST] drafts, made with no AI or search calls. Chosen ones go to WordPress as drafts only, never live.",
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

  return (
    <div className="flex flex-col items-start gap-2">
      <div role="radiogroup" aria-label="Autopilot" className="flex flex-wrap gap-2">
        {(["off", "all", "telegram"] as const).map((choice) => (
          <Button
            key={choice}
            type="button"
            role="radio"
            aria-checked={current === choice}
            variant={current === choice ? "default" : "outline"}
            size="sm"
            disabled={pending || (choice === "telegram" && !telegramReady)}
            onClick={() => choose(choice)}
          >
            {LABEL[choice]}
          </Button>
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        {telegramReady && (
          <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={connect}>
            Connect Telegram
          </Button>
        )}
        {current !== "off" && (
          <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={test}>
            Send a test run
          </Button>
        )}
      </div>
      {pending && <p className="text-xs text-muted-foreground">Saving…</p>}
      {notice && <p className="text-xs text-muted-foreground">{notice}</p>}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
