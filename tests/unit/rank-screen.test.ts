// Fix 3 (Dec 2026): Gemini screens before each publisher's cap of 20, so the places of the stories
// it rejects go to that publisher's next real news instead of staying empty.
import { describe, expect, it, vi } from "vitest";
import type { ScreenVerdict } from "@/features/research/gemini";
import type { DiscoveredItem, ResearchRun } from "@/features/research/types";

vi.mock("@/features/research/gemini", async (importActual) => ({
  ...(await importActual<typeof import("@/features/research/gemini")>()),
  screenBatch: vi.fn(),
}));
vi.mock("@/features/research/google-news", async (importActual) => ({
  ...(await importActual<typeof import("@/features/research/google-news")>()),
  googleNewsHeadlines: vi.fn(async () => ({ titles: [], failed: 0 })),
}));
vi.mock("@/features/research/trending", () => ({ measureTrending: vi.fn(async () => 0) }));
vi.mock("@/features/research/seen-stories", async (importActual) => ({
  ...(await importActual<typeof import("@/features/research/seen-stories")>()),
  findSeen: vi.fn(async () => ({ byUrl: new Map(), byTitle: new Map() })),
}));
vi.mock("@/features/research/operations", () => ({ passIdFor: vi.fn(async () => "pass") }));

const gemini = await import("@/features/research/gemini");
const { rankRun } = await import("@/features/research/rank");

const now = Date.parse("2026-12-14T02:00:00Z");
const COMPANIES = [
  "Infosys",
  "Wipro",
  "Cipla",
  "Lupin",
  "Titan",
  "Dabur",
  "Marico",
  "Havells",
  "Bosch",
  "Siemens",
  "Biocon",
  "Voltas",
  "Polycab",
  "Trent",
  "Zomato",
  "Nykaa",
  "Paytm",
  "Delhivery",
  "Mankind",
  "Coforge",
  "Persistent",
  "Mphasis",
  "Escorts",
  "Bharat Forge",
  "Apollo Tyres",
];

// Distinct wording, so no two stories merge as one event.
const EVENTS = [
  "Opinion: rally looks stretched",
  "Opinion: valuation bubble ahead",
  "Opinion: avoid until clarity",
  "Opinion: margins may disappoint",
  "Opinion: patient investors rewarded",
  "Opinion: management credibility questioned",
  "declares interim dividend",
  "wins railway contract",
  "appoints chief financial officer",
  "acquires solar startup",
  "receives USFDA approval",
  "announces bonus issue",
  "opens Pune factory",
  "signs defence agreement",
  "launches electric scooter",
  "completes QIP fundraise",
  "gets NCLT nod",
  "names independent director",
  "buys Chennai land parcel",
  "posts record exports",
  "settles tax dispute",
  "expands Gujarat capacity",
  "commissions wind project",
  "secures overseas licence",
  "lists green bonds",
];

// 25 stories from one publisher; the 6 opinion pieces score highest on the rules (newest).
const items: DiscoveredItem[] = COMPANIES.map((name, i) => ({
  url: `https://www.moneycontrol.com/news/${i}.html`,
  title: i < 6 ? `${EVENTS[i]!.replace(":", `: ${name}`)}` : `${name} ${EVENTS[i]}`,
  snippet: "",
  publishedAt: new Date(now - (i + 1) * 60_000).toISOString(),
  sourceId: "moneycontrol",
  publisher: "Moneycontrol",
  method: "sitemap",
  topics: ["Company announcements"],
}));

function run(): ResearchRun {
  return {
    runId: "11111111-2222-3333-4444-555555555555",
    window: {
      start: new Date(now - 24 * 3_600_000).toISOString(),
      end: new Date(now).toISOString(),
    },
    items,
    excluded: [],
    candidates: [],
    counts: {},
    warnings: [],
    errorCounts: {},
    timings: [],
  } as unknown as ResearchRun;
}

describe("Gemini screen before the per-source cap", () => {
  it("fills a publisher's 20 places with real news after rejecting opinion pieces", async () => {
    vi.mocked(gemini.screenBatch).mockImplementation(async (batch) =>
      batch.map((c): ScreenVerdict => ({
        id: c.id,
        relevant: true,
        newsworthy: !c.headline.startsWith("Opinion"),
        impact: "medium",
        verifiable: true,
        reason: "test",
      })),
    );
    const r = run();
    await rankRun(r, { apiKey: "g", model: "m" });
    const headlines = r.candidates.map((c) => c.headline);
    expect(headlines.some((h) => h.startsWith("Opinion"))).toBe(false);
    expect(r.candidates).toHaveLength(19); // every real story; the cap of 20 isn't reached
    expect(r.counts.belowSourceCap).toBe(0);
    // Every story was screened, not only the rules' top 20.
    expect(vi.mocked(gemini.screenBatch).mock.calls.flatMap(([b]) => b)).toHaveLength(25);
  });

  it("without Gemini the cap still keeps each publisher's best 20", async () => {
    const r = run();
    await rankRun(r, { apiKey: undefined, model: "m" });
    expect(r.candidates).toHaveLength(20);
    expect(r.counts.belowSourceCap).toBe(5);
  });
});
