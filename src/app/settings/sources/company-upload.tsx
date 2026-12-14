"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { importCompanyList, type ImportState } from "./actions";

/** Uploads NSE's EQUITY_L.csv into the company list, or the Nifty 500 list (the big companies). */
export function CompanyUpload() {
  const [state, action, pending] = useActionState<ImportState, FormData>(importCompanyList, {
    error: null,
    done: null,
  });
  return (
    <form action={action} className="flex flex-col gap-2 sm:flex-row sm:items-center">
      <input
        type="file"
        name="file"
        accept=".csv,text/csv"
        required
        aria-label="NSE company list (EQUITY_L.csv) or Nifty 500 list (ind_nifty500list.csv)"
        className="text-sm"
      />
      <Button type="submit" size="sm" disabled={pending}>
        {pending ? "Importing…" : "Import"}
      </Button>
      {state.error && (
        <p role="alert" className="text-xs text-destructive">
          {state.error}
        </p>
      )}
      {state.done && (
        <p role="status" className="text-xs text-muted-foreground">
          {state.done}
        </p>
      )}
    </form>
  );
}
