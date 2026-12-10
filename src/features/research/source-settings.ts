import "server-only";
import { DEFAULT_SOURCES, sourceDomain } from "@/features/dashboard/data";
import { db } from "@/lib/db";
import { needsTavily } from "./discovery";
import { OFFICIAL_SOURCES } from "./official-discovery";
import type { ConfiguredSource } from "./types";

/** Every source, on or off by the admins' choice (else the code default). */
export async function configuredSources(): Promise<ConfiguredSource[]> {
  const rows = await db().sourceSetting.findMany();
  const chosen = new Map(rows.map((r) => [r.sourceId, r.enabled]));
  return DEFAULT_SOURCES.map((s) => ({
    id: s.id,
    name: s.name,
    url: s.url,
    domain: sourceDomain(s),
    enabled: chosen.get(s.id) ?? s.enabled,
    ...(s.note && { note: s.note }),
    paidSearch: needsTavily(s),
  }));
}

/** The official sources (SEBI, RBI, NSE, BSE), each on unless an admin switched it off. */
export async function configuredOfficialSources(): Promise<ConfiguredSource[]> {
  const rows = await db().sourceSetting.findMany({
    where: { sourceId: { in: OFFICIAL_SOURCES.map((s) => s.id) } },
  });
  const chosen = new Map(rows.map((r) => [r.sourceId, r.enabled]));
  return OFFICIAL_SOURCES.map((s) => ({
    id: s.id,
    name: s.name,
    url: `https://www.${s.domain}/`,
    domain: s.domain,
    enabled: chosen.get(s.id) ?? true,
    note: s.note,
    paidSearch: false,
  }));
}

/** Sets whether a source (news or official) is on by default. False for an unknown source id. */
export async function setSourceDefault(sourceId: string, enabled: boolean): Promise<boolean> {
  if (![...DEFAULT_SOURCES, ...OFFICIAL_SOURCES].some((s) => s.id === sourceId)) return false;
  await db().sourceSetting.upsert({
    where: { sourceId },
    create: { sourceId, enabled },
    update: { enabled },
  });
  return true;
}
