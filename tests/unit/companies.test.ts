// Company list: name normalising and NSE list parsing (pure), import/resolve/remember against the
// QA database (TEST_DATABASE_URL; skipped without one).
import { afterAll, describe, expect, it } from "vitest";
import { hasDb } from "./qa-db";

const co = await import("@/features/research/companies");
const { db } = await import("@/lib/db");

const CSV = `﻿SYMBOL,NAME OF COMPANY, SERIES, DATE OF LISTING, PAID UP VALUE, MARKET LOT, ISIN NUMBER, FACE VALUE
ZZTESTINFY,Zztest Infosys Limited,EQ,08-FEB-1995,5,1,INE00ZZ01019,5
ZZTESTMM,"Zztest Mahindra & Mahindra Limited",EQ,17-NOV-1995,5,1,INE00ZZ01027,5
,Missing Symbol Ltd,EQ,01-JAN-2000,1,1,INE00ZZ01035,1
ZZTESTINFY,Zztest Infosys Limited,EQ,08-FEB-1995,5,1,INE00ZZ01019,5
`;

const INDEX = `Company Name,Industry,Symbol,Series,ISIN Code
Zztest Infosys Ltd.,Information Technology,ZZTESTINFY,EQ,INE00ZZ01019
Zztest New Co Ltd.,Financial Services,ZZTESTNEW,EQ,INE00ZZ01043
`;

describe("company list (pure)", () => {
  it("normalises names: case, suffixes, '&', punctuation and a leading 'The'", () => {
    expect(co.normalizeCompany("Infosys Limited")).toBe("infosys");
    expect(co.normalizeCompany("Infosys Ltd.")).toBe("infosys");
    expect(co.normalizeCompany("Mahindra & Mahindra Ltd")).toBe("mahindra and mahindra");
    expect(co.normalizeCompany("The Indian Hotels Company Limited")).toBe("indian hotels company");
    expect(co.normalizeCompany("Reliance Jio Infocomm Pvt. Ltd.")).toBe("reliance jio infocomm");
  });

  it("parses NSE's EQUITY_L.csv: headers with spaces, quotes, BOM, missing and repeated symbols", () => {
    expect(co.parseNseList(CSV)).toEqual([
      { symbol: "ZZTESTINFY", name: "Zztest Infosys Limited", isin: "INE00ZZ01019" },
      { symbol: "ZZTESTMM", name: "Zztest Mahindra & Mahindra Limited", isin: "INE00ZZ01027" },
    ]);
    expect(co.parseNseList("name,website\nAcme,acme.com")).toEqual([]); // not NSE's list
  });

  it("knows Jio's listed parent", () => {
    expect(co.LISTED_PARENTS[co.normalizeCompany("Jio Platforms Limited")]).toBe(
      "Reliance Industries",
    );
  });
});

afterAll(async () => {
  if (hasDb) await db().company.deleteMany({ where: { nseSymbol: { startsWith: "ZZTEST" } } });
});

describe.skipIf(!hasDb)("company list (PostgreSQL)", () => {
  it("imports, finds by name variants or symbol, remembers domains once, and keeps them on re-import", async () => {
    await db().company.deleteMany({ where: { nseSymbol: { startsWith: "ZZTEST" } } });
    expect(await co.importCompanies(co.parseNseList(CSV))).toBe(2);

    const byName = await co.resolveCompany("Zztest Infosys Ltd.");
    expect(byName.company).toMatchObject({ nseSymbol: "ZZTESTINFY", domains: [] });
    expect((await co.resolveCompany("zztestmm")).company?.name).toBe(
      "Zztest Mahindra & Mahindra Limited",
    );
    expect((await co.resolveCompany("Unknown Zztest Co")).company).toBeNull();

    await co.rememberCompanyDomain("Zztest Infosys Limited", "zztest-infosys.com");
    await co.rememberCompanyDomain("ZZTEST INFOSYS", "zztest-infosys.com"); // no duplicate
    await co.importCompanies(co.parseNseList(CSV)); // re-import keeps domains
    expect((await co.resolveCompany("Zztest Infosys")).company?.domains).toEqual([
      "zztest-infosys.com",
    ]);
    expect((await co.companyListStatus()).count).toBeGreaterThanOrEqual(2);
  });

  it("marks the Nifty 500 as the big companies, adding missing ones and unmarking the rest", async () => {
    await db().company.deleteMany({ where: { nseSymbol: { startsWith: "ZZTEST" } } });
    await co.importCompanies(co.parseNseList(CSV));
    expect(co.parseNseList(INDEX)).toEqual([]); // the importer tells the two files apart
    expect(await co.importBigCompanies(co.parseIndexList(INDEX))).toBe(2);
    let big = await co.bigCompanies();
    expect(big.symbols.has("ZZTESTINFY")).toBe(true);
    expect(big.symbols.has("ZZTESTNEW")).toBe(true); // not in EQUITY_L: added
    expect(big.symbols.has("ZZTESTMM")).toBe(false);
    expect(big.names).toContain("zztest new co");

    await co.importBigCompanies(co.parseIndexList(INDEX).slice(1)); // left the index
    big = await co.bigCompanies();
    expect(big.symbols.has("ZZTESTINFY")).toBe(false);
    expect((await co.companyListStatus()).big).toBeGreaterThanOrEqual(1);
    await db().company.updateMany({ where: { bigCompany: true }, data: { bigCompany: false } });
  });
});
