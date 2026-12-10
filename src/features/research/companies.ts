import "server-only";
import { db } from "@/lib/db";

/** Words that don't distinguish companies ("Infosys Limited" = "Infosys Ltd." = "Infosys"). */
const SUFFIXES = new Set(
  "limited ltd pvt private inc incorporated corporation corp plc llp".split(" "),
);

/** A company name as names are compared: lower-case, "&" as "and", no suffixes or punctuation. */
export function normalizeCompany(name: string): string {
  const words = name
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .filter((w) => w && !SUFFIXES.has(w));
  if (words[0] === "the" && words.length > 1) words.shift();
  return words.join(" ");
}

/**
 * Unlisted subsidiaries whose material events their listed parent files with the exchanges, so
 * the parent's filing is official evidence for the subsidiary's claims. Keys: normalised names.
 * Add entries as stories need them.
 */
export const LISTED_PARENTS: Readonly<Record<string, string>> = {
  jio: "Reliance Industries",
  "jio platforms": "Reliance Industries",
  "reliance jio": "Reliance Industries",
  "reliance jio infocomm": "Reliance Industries",
  "reliance retail": "Reliance Industries",
  "reliance retail ventures": "Reliance Industries",
};

export type ListedCompany = { symbol: string; name: string; isin: string | null };

/** Splits one CSV line, honouring double quotes ("a, b" stays one field). */
function csvFields(line: string): string[] {
  const fields: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quoted && ch === '"' && line[i + 1] === '"') {
      field += '"';
      i++;
    } else if (ch === '"') {
      quoted = !quoted;
    } else if (ch === "," && !quoted) {
      fields.push(field.trim());
      field = "";
    } else {
      field += ch;
    }
  }
  fields.push(field.trim());
  return fields;
}

/**
 * NSE's equity list (EQUITY_L.csv: "SYMBOL, NAME OF COMPANY, SERIES, …, ISIN NUMBER, …").
 * Columns are found by their header names; rows without a symbol or name are skipped.
 */
export function parseNseList(csv: string): ListedCompany[] {
  const lines = csv
    .replace(/^﻿/, "")
    .split(/\r?\n/)
    .filter((l) => l.trim());
  if (lines.length === 0) return [];
  const header = csvFields(lines[0]!).map((h) => h.toUpperCase());
  const col = (name: string) => header.indexOf(name);
  const [symbol, name, isin] = [col("SYMBOL"), col("NAME OF COMPANY"), col("ISIN NUMBER")];
  if (symbol < 0 || name < 0) return [];
  const companies = new Map<string, ListedCompany>();
  for (const line of lines.slice(1)) {
    const f = csvFields(line);
    const s = f[symbol]?.toUpperCase();
    const n = f[name];
    if (!s || !n) continue;
    companies.set(s, { symbol: s, name: n, isin: (isin >= 0 && f[isin]) || null });
  }
  return [...companies.values()];
}

/**
 * An index's constituents as NSE publishes them (ind_nifty500list.csv: "Company Name, Industry,
 * Symbol, Series, ISIN Code"). Empty for any other file (EQUITY_L.csv has "NAME OF COMPANY").
 */
export function parseIndexList(csv: string): ListedCompany[] {
  const lines = csv
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .filter((l) => l.trim());
  if (lines.length === 0) return [];
  const header = csvFields(lines[0]!).map((h) => h.toUpperCase());
  const col = (name: string) => header.indexOf(name);
  const [symbol, name, isin] = [col("SYMBOL"), col("COMPANY NAME"), col("ISIN CODE")];
  if (symbol < 0 || name < 0) return [];
  const companies = new Map<string, ListedCompany>();
  for (const line of lines.slice(1)) {
    const f = csvFields(line);
    const s = f[symbol]?.toUpperCase();
    const n = f[name];
    if (!s || !n) continue;
    companies.set(s, { symbol: s, name: n, isin: (isin >= 0 && f[isin]) || null });
  }
  return [...companies.values()];
}

/**
 * Makes `list` (the Nifty 500) the big companies: each is added if missing and marked, every other
 * company unmarked. Their NSE and BSE filings are the ones discovery turns into stories.
 */
export async function importBigCompanies(list: readonly ListedCompany[]): Promise<number> {
  for (let i = 0; i < list.length; i += 200) {
    await db().$transaction(
      list.slice(i, i + 200).map((c) =>
        db().company.upsert({
          where: { nseSymbol: c.symbol },
          create: {
            name: c.name,
            normalized: normalizeCompany(c.name),
            aliases: [],
            nseSymbol: c.symbol,
            isin: c.isin,
            domains: [],
            bigCompany: true,
          },
          update: { bigCompany: true },
        }),
      ),
    );
  }
  await db().company.updateMany({
    where: { bigCompany: true, nseSymbol: { notIn: list.map((c) => c.symbol) } },
    data: { bigCompany: false },
  });
  return list.length;
}

/** The big companies (Nifty 500): their NSE symbols and normalised names. Empty until uploaded. */
export async function bigCompanies(): Promise<{ symbols: Set<string>; names: string[] }> {
  const rows = await db().company.findMany({
    where: { bigCompany: true },
    select: { nseSymbol: true, normalized: true, aliases: true },
  });
  return {
    symbols: new Set(rows.flatMap((r) => (r.nseSymbol ? [r.nseSymbol] : []))),
    names: [...new Set(rows.flatMap((r) => [r.normalized, ...r.aliases]).filter(Boolean))],
  };
}

/** Adds or renames companies by NSE symbol; their validated domains are kept. Count of rows. */
export async function importCompanies(list: readonly ListedCompany[]): Promise<number> {
  for (let i = 0; i < list.length; i += 200) {
    await db().$transaction(
      list.slice(i, i + 200).map((c) =>
        db().company.upsert({
          where: { nseSymbol: c.symbol },
          create: {
            name: c.name,
            normalized: normalizeCompany(c.name),
            aliases: [],
            nseSymbol: c.symbol,
            isin: c.isin,
            domains: [],
          },
          update: { name: c.name, normalized: normalizeCompany(c.name), isin: c.isin },
        }),
      ),
    );
  }
  return list.length;
}

export type ResolvedCompany = {
  /** The listed company itself, when the name is one. */
  company: { name: string; nseSymbol: string | null; domains: string[] } | null;
  /** The listed parent that files for this (unlisted) subsidiary. */
  parentName: string | null;
};

/** Finds a company by name, alias or NSE symbol, and its listed parent if it's a subsidiary. */
export async function resolveCompany(name: string): Promise<ResolvedCompany> {
  const normalized = normalizeCompany(name);
  const parentName = LISTED_PARENTS[normalized] ?? null;
  if (!normalized) return { company: null, parentName };
  const company = await db().company.findFirst({
    where: {
      OR: [
        { normalized },
        { aliases: { has: normalized } },
        { nseSymbol: name.trim().toUpperCase() },
      ],
    },
    select: { name: true, nseSymbol: true, domains: true },
  });
  return { company, parentName };
}

/** Saves a validated official domain on the company (if it's in the list); no duplicates. */
export async function rememberCompanyDomain(name: string, domain: string): Promise<void> {
  const normalized = normalizeCompany(name);
  if (!normalized) return;
  const company = await db().company.findFirst({
    where: { OR: [{ normalized }, { aliases: { has: normalized } }] },
    select: { id: true, domains: true },
  });
  if (company && !company.domains.includes(domain))
    await db().company.update({
      where: { id: company.id },
      data: { domains: { push: domain } },
    });
}

/** How many companies are listed, and when the list last changed (admin page). */
export async function companyListStatus(): Promise<{
  count: number;
  big: number;
  updatedAt: Date | null;
}> {
  const [count, big, latest] = await Promise.all([
    db().company.count(),
    db().company.count({ where: { bigCompany: true } }),
    db().company.findFirst({ orderBy: { updatedAt: "desc" }, select: { updatedAt: true } }),
  ]);
  return { count, big, updatedAt: latest?.updatedAt ?? null };
}
