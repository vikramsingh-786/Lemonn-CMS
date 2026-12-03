// The gold set: real (and seed) stories with their correct verification result, replayed through
// the gate and the story warnings. Add a case: "Export as test case" on a story's verification
// details (admins), correct `expected` to the truth, write `note`, save it in tests/gold/cases/.
// Run alone: npx pnpm@10.34.7 vitest run tests/unit/gold-set.test.ts
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { caseFromRun, replay, type GoldCase, type GoldResult } from "@/features/research/gold";
import { candidate, record } from "./fixtures";

const DIR = join(import.meta.dirname, "..", "gold", "cases");
const cases: GoldCase[] = readdirSync(DIR)
  .filter((f) => f.endsWith(".json"))
  .sort()
  .map((f) => JSON.parse(readFileSync(join(DIR, f), "utf8")) as GoldCase);

const tally = { stories: 0, storiesRight: 0, claims: 0, claimsRight: 0, flags: 0, flagsRight: 0 };
const misses: string[] = [];

function score(g: GoldCase, got: GoldResult) {
  const want = g.expected;
  tally.stories++;
  if (got.status === want.status) tally.storiesRight++;
  for (const [id, status] of Object.entries(want.claims)) {
    tally.claims++;
    if (got.claims[id] === status) tally.claimsRight++;
  }
  tally.flags++;
  if ([...got.flags].sort().join() === [...want.flags].sort().join()) tally.flagsRight++;
}

const same = (got: GoldResult, want: GoldResult) =>
  got.status === want.status &&
  JSON.stringify(Object.entries(got.claims).sort()) ===
    JSON.stringify(Object.entries(want.claims).sort()) &&
  [...got.flags].sort().join() === [...want.flags].sort().join();

describe("gold set", () => {
  it("has cases", () => expect(cases.length).toBeGreaterThan(0));

  for (const g of cases)
    it(`${g.id}: ${g.note || "(no note)"}`, () => {
      const got = replay(g);
      score(g, got);
      if (g.knownMiss) {
        misses.push(`${g.id}: ${g.knownMiss}`);
        expect(same(got, g.expected), "now passes: remove its knownMiss").toBe(false);
        return;
      }
      expect({ ...got, flags: [...got.flags].sort() }).toEqual({
        ...g.expected,
        flags: [...g.expected.flags].sort(),
      });
    });

  afterAll(() => {
    const pct = (a: number, b: number) => (b === 0 ? "n/a" : `${Math.round((100 * a) / b)}%`);
    console.info(
      [
        `Gold set: ${cases.length} stories`,
        `  story status  ${tally.storiesRight}/${tally.stories} (${pct(tally.storiesRight, tally.stories)})`,
        `  claim status  ${tally.claimsRight}/${tally.claims} (${pct(tally.claimsRight, tally.claims)})`,
        `  warnings      ${tally.flagsRight}/${tally.flags} (${pct(tally.flagsRight, tally.flags)})`,
        ...(misses.length > 0 ? ["  known misses:", ...misses.map((m) => `    ${m}`)] : []),
      ].join("\n"),
    );
  });
});

describe("exporting a story from a run", () => {
  const FILING =
    "TVS MOTOR COMPANY LIMITED Outcome of Board Meeting. Profit After Tax grew by 52% at Rs. 1,377 Crores in Q2 FY27.";
  const story = () =>
    candidate({
      headline: "TVS Motor Q2 profit jumps 52% to ₹1,377 crore",
      status: "verified",
      claims: [
        {
          id: "c1-k1",
          claim: "TVS Motor's Q2 profit jumped 52% to ₹1,377 crore",
          type: "earnings",
          status: "verified",
          materiality: "high",
          authority: "TVS Motor Company",
          authorityKind: "company",
          figures: ["52%", "₹1,377 crore"],
          stage: "not_applicable",
          basis: "fact",
          links: [{ evidenceId: "c1-e1", relation: "supports" }],
          evidenceUrls: [],
          explanation: "",
          gaps: "",
        },
      ],
      evidence: [record({ id: "c1-e1" }), record({ id: "c1-e2", url: "https://x.example/unseen" })],
      officialSources: [
        { entity: "TVS Motor Company", domain: "tvsmotor.com", status: "validated", reason: "" },
      ],
      flags: [],
    });
  const passages = {
    "c1-e1": { text: FILING, organisation: "TVS Motor Company", url: "u" },
  };

  it("keeps what the matcher saw and replays to the run's result", () => {
    const g = caseFromRun(story(), passages, "run r, story c1")!;
    expect(g.id).toBe("tvs-motor-q2-profit-jumps-52-to-1-377-crore");
    expect(g.evidence.map((e) => e.id)).toEqual(["c1-e1"]); // only evidence with a passage
    expect(g.expected).toEqual({ status: "verified", claims: { "c1-k1": "verified" }, flags: [] });
    expect(replay(g)).toEqual(g.expected);
  });

  it("can't export a story without stored passages", () => {
    expect(caseFromRun(story(), {}, "run r, story c1")).toBeNull();
  });
});
