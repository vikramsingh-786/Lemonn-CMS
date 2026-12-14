"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  importBigCompanies,
  importCompanies,
  parseIndexList,
  parseNseList,
} from "@/features/research/companies";
import { setSourceDefault } from "@/features/research/source-settings";
import { getCurrentUser } from "@/lib/auth";
import { can } from "@/lib/roles";

const schema = z.object({ sourceId: z.string().max(40), enabled: z.boolean() });

/** Turns a news source on or off by default for everyone's new runs (admins only). */
export async function setDefault(
  sourceId: string,
  enabled: boolean,
): Promise<{ error: string | null }> {
  const me = await getCurrentUser();
  if (!me) return { error: "Your session has ended. Sign in again." };
  if (!can(me.role, "sources:manage")) return { error: "Only admins can change the defaults." };
  const parsed = schema.safeParse({ sourceId, enabled });
  if (!parsed.success || !(await setSourceDefault(parsed.data.sourceId, parsed.data.enabled)))
    return { error: "Unknown source." };
  revalidatePath("/settings/sources");
  return { error: null };
}

export type ImportState = { error: string | null; done: string | null };

/** Imports NSE's equity list (EQUITY_L.csv) into the company list (admins only). */
export async function importCompanyList(_p: ImportState, form: FormData): Promise<ImportState> {
  const me = await getCurrentUser();
  if (!me) return { error: "Your session has ended. Sign in again.", done: null };
  if (!can(me.role, "sources:manage"))
    return { error: "Only admins can update the company list.", done: null };
  const file = form.get("file");
  if (!(file instanceof File) || file.size === 0)
    return { error: "Choose NSE's EQUITY_L.csv file.", done: null };
  if (file.size > 2_000_000) return { error: "That file is too large (max 2 MB).", done: null };
  const text = await file.text();
  // The Nifty 500 list (ind_nifty500list.csv): the big companies whose filings become stories.
  const index = parseIndexList(text);
  if (index.length > 0) {
    try {
      await importBigCompanies(index);
    } catch (e) {
      console.error("big company import failed", e);
      return { error: "Import failed. Try again.", done: null };
    }
    revalidatePath("/settings/sources");
    return {
      error: null,
      done: `Marked ${index.length} big companies: only their NSE and BSE filings become stories.`,
    };
  }
  const list = parseNseList(text);
  if (list.length === 0)
    return {
      error: "No companies found. Is this NSE's EQUITY_L.csv or the Nifty 500 list?",
      done: null,
    };
  try {
    await importCompanies(list);
  } catch (e) {
    console.error("company import failed", e);
    return { error: "Import failed. Try again.", done: null };
  }
  revalidatePath("/settings/sources");
  return { error: null, done: `Imported ${list.length} companies.` };
}
