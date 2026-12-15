"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { setActive } from "./actions";

/** Deactivates an account (after a confirmation) or reactivates it; explains a refusal. */
export function ActiveToggle({
  userId,
  name,
  active,
}: {
  userId: string;
  name: string;
  active: boolean;
}) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function toggle() {
    if (
      active &&
      !window.confirm(
        `Deactivate ${name}? They are signed out everywhere and can't sign in until an admin reactivates them.`,
      )
    )
      return;
    setError(null);
    startTransition(async () => {
      const result = await setActive(userId, !active).catch(() => ({
        error: "Couldn't save. Try again.",
      }));
      if (result.error) setError(result.error);
    });
  }

  return (
    <div className="flex flex-col gap-1">
      <Button type="button" variant="outline" size="sm" disabled={pending} onClick={toggle}>
        {pending ? "Saving…" : active ? "Deactivate" : "Reactivate"}
      </Button>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
