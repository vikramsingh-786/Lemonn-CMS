"use client";

import { useState, useTransition } from "react";
import { UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PASSWORD_MIN } from "@/lib/password-rules";
import { ROLES, ROLE_LABEL, type Role } from "@/lib/roles";
import { createUser } from "./actions";

const FIELD =
  "h-9 w-full rounded-md border border-input bg-card px-2.5 text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

/** Adds an account (the only way to get one): name, work email, role and a temporary password. */
export function AddUser() {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("team");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function save(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      const result = await createUser({ name, email, role, password }).catch(() => ({
        error: "Couldn't add the account. Try again.",
      }));
      if (result.error) return setError(result.error);
      setAdded(`${name} (${email.trim().toLowerCase()})`);
      setName("");
      setEmail("");
      setPassword("");
      setRole("team");
      setOpen(false);
    });
  }

  if (!open)
    return (
      <div className="flex flex-col items-start gap-2">
        <Button
          type="button"
          size="sm"
          onClick={() => {
            setOpen(true);
            setAdded(null);
          }}
        >
          <UserPlus aria-hidden />
          Add user
        </Button>
        {added && (
          <p role="status" className="text-sm text-muted-foreground">
            Added {added}. Tell them their email and temporary password; they can change it on their
            Account page.
          </p>
        )}
      </div>
    );

  return (
    <form
      onSubmit={save}
      aria-label="Add user"
      className="surface-raised flex flex-col gap-3 rounded-lg border border-border bg-card p-5"
    >
      <h2 className="font-display text-lg font-semibold tracking-tight">Add user</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm">
          Name
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoComplete="off"
            required
            maxLength={80}
            autoFocus
            className={FIELD}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Work email
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            required
            maxLength={200}
            className={FIELD}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Role
          <select value={role} onChange={(e) => setRole(e.target.value as Role)} className={FIELD}>
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABEL[r]}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          Temporary password
          <input
            type="text"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={`At least ${PASSWORD_MIN} characters`}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            required
            className={FIELD}
          />
        </label>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={pending || password.length < PASSWORD_MIN}>
          {pending ? "Adding…" : "Add user"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => {
            setOpen(false);
            setError(null);
          }}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
