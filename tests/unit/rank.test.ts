import { describe, expect, it } from "vitest";
import { addTrending, byRank, capPerSource, clean, scoreClusters } from "@/features/research/rank";
import type { DiscoveredItem } from "@/features/research/types";

const now = Date.parse("2026-10-28T12:00:00Z");
const window = {
  start: new Date(now - 24 * 3_600_000).toISOString(),
  end: new Date(now).toISOString(),
};
const item = (o: Partial<DiscoveredItem>): DiscoveredItem => ({
  url: "https://www.livemint.com/a.html",
  title: "t",
  snippet: "",
  publishedAt: new Date(now - 3_600_000).toISOString(),
  sourceId: "mint-markets",
  publisher: "Mint Markets",
  method: "sitemap",
  topics: ["Company announcements"],
  ...o,
});

describe("Step 4 clean + rank (unchanged by Step 5)", () => {
  it("excludes undated items, merges duplicate headlines and ranks announcements above tips", () => {
    const items = [
      item({
        url: "https://www.livemint.com/1",
        title: "Meesho Q2 results: Net loss narrows 68% to Rs 132 crore",
      }),
      item({
        url: "https://www.cnbctv18.com/2",
        publisher: "CNBC TV18",
        sourceId: "cnbctv18",
        title: "Meesho Q2 results: Net loss narrows 68% to ₹132 crore",
      }),
      item({
        url: "https://www.livemint.com/3",
        title: "Top 2 stocks to buy for short-term: Zydus, Whirlpool",
        topics: ["Market-moving news"],
      }),
      item({ url: "https://www.livemint.com/4", title: "Undated story", publishedAt: null }),
    ];
    const { clusters, excluded, duplicatesRemoved } = clean(items, window);
    expect(duplicatesRemoved).toBe(1);
    expect(excluded.map((e) => e.reason)).toEqual(["timestamp_unverified"]);
    const ranked = scoreClusters(clusters, window)
      .map((r) => r.candidate)
      .sort(byRank);
    expect(ranked[0]!.headline).toContain("Meesho");
    expect(ranked[0]!.otherReports).toHaveLength(1);
    expect(ranked.at(-1)!.rankReasons.join(" ")).toContain("tips −6");
  });
});

/** Rules score of one standalone story (no duplicates). */
function score(o: Partial<DiscoveredItem>) {
  const { clusters } = clean([item(o)], window);
  return scoreClusters(clusters, window)[0]!.candidate;
}
const hoursAgo = (h: number) => new Date(now - h * 3_600_000).toISOString();

describe("Step 4b rule weights: announcement > topic = coverage > recency", () => {
  it("scores each signal at its configured weight", () => {
    const c = score({
      title: "TVS Motor Q2 results: net profit rises 52%",
      publishedAt: hoursAgo(5),
    });
    expect(c.score).toBe(6 + 5 + 5); // announcement + top topic + ≤6h
    expect(c.rankReasons).toEqual([
      "recency +5 (5h old)",
      "topic +5 (Company announcements)",
      "announcement +6",
    ]);
    // Older than 10h earns 2 recency points (while since the previous run: see freshness).
    expect(score({ title: "XYZ appoints new CFO", publishedAt: hoursAgo(20) }).score).toBe(
      6 + 5 + 2,
    );
  });

  it("ranks an old announcement above a fresh, widely covered market move", () => {
    const window1 = { ...window };
    const items = [
      item({
        url: "https://www.livemint.com/cfo",
        title: "XYZ appoints new CFO",
        publishedAt: hoursAgo(20),
      }),
      ...["Mint Markets", "CNBC TV18", "Moneycontrol", "Economic Times Markets"].map(
        (publisher, i) =>
          item({
            url: `https://www.livemint.com/sensex-${i}`,
            publisher,
            title: "Sensex crashes 1,200 points as banks drag",
            topics: ["Market-moving news"],
            publishedAt: hoursAgo(1),
          }),
      ),
    ];
    const ranked = scoreClusters(clean(items, window1).clusters, window1)
      .map((r) => r.candidate)
      .sort(byRank);
    expect(ranked.map((c) => c.score)).toEqual([13, 3 + 3 + 6]); // topic + 4 publishers + recency
    expect(ranked[0]!.headline).toBe("XYZ appoints new CFO");
    // Published before the previous run, the announcement loses its recency and falls below.
    const window2 = { ...window, freshFrom: hoursAgo(14) };
    const fresh = scoreClusters(clean(items, window2).clusters, window2)
      .map((r) => r.candidate)
      .sort(byRank);
    expect(fresh.map((c) => c.score)).toEqual([12, 6 + 5 - 2]);
    expect(fresh[0]!.headline).toMatch(/^Sensex/);
    expect(fresh[1]!.rankReasons[0]).toBe("recency −2 (20h old, before the previous run)");
  });

  it("catches results phrasing beyond 'Q2 results'", () => {
    for (const title of [
      "Birlasoft Q2 revenue growth beats estimates",
      "Infosys Q2 earnings top street view",
      "Bajaj Auto September quarter profit jumps 20%",
      "L&T bags order worth ₹5,000 crore",
      "Adani Ports acquires stake in Australian terminal",
      "HUL fixes record date for interim dividend",
    ])
      expect(score({ title }).rankReasons, title).toContain("announcement +6");
  });

  it("counts official IPO events as announcements, not grey market talk (3 Dec 2026)", () => {
    for (const title of [
      "Emmvee Photovoltaic sets price band at Rs 206-217 per share",
      "Pine Labs IPO opens today: check lot size and key dates",
      "Meesho IPO subscribed 12.3 times on final day",
      "Lenskart IPO subscribed 28x on day 3",
      "Indo-MIM lists at 45% premium over issue price",
      "Tata Capital shares make muted market debut",
      "Groww files RHP with SEBI ahead of IPO",
    ])
      expect(score({ title, topics: ["IPO"] }).rankReasons, title).toContain("announcement +6");
    for (const title of [
      "Meesho IPO GMP today signals 30% listing gain",
      "Lenskart IPO allotment status: how to check online",
      "Should you subscribe to the Pine Labs IPO?",
    ])
      expect(score({ title, topics: ["IPO"] }).rankReasons, title).not.toContain("announcement +6");
  });

  it("sizes penalties to cancel what they guard against", () => {
    const tips = score({
      title: "Infosys Q2 results: buy, target prices raised",
      publishedAt: hoursAgo(2),
    });
    expect(tips.rankReasons).toContain("tips −6"); // plural "prices" is caught
    expect(tips.rankReasons).not.toContain("announcement +6"); // a tip is not the announcement
    expect(tips.score).toBe(5 + 6 - 6);
    const explainer = score({
      title: "What is open interest in F&O?",
      topics: ["F&O and derivatives"],
      publishedAt: hoursAgo(3),
    });
    expect(explainer.rankReasons).toEqual(
      expect.arrayContaining(["explainer −5", "question headline −4"]),
    );
    expect(explainer.score).toBe(0); // topic 3 + recency 6 − 5 − 4
  });

  it("withholds the announcement bonus from previews and explainers of announcements", () => {
    const preview = score({
      title: "RIL Q2 Results Preview: Profit outlook brightens",
      publishedAt: hoursAgo(2),
    });
    expect(preview.rankReasons).toEqual([
      "recency +6 (2h old)",
      "topic +5 (Company announcements)",
      "live/preview −3",
    ]);
    const explainer = score({
      title: "Stock split explained: what Nestle's 1:10 split means",
      publishedAt: hoursAgo(2),
    });
    expect(explainer.rankReasons).not.toContain("announcement +6");
    expect(explainer.rankReasons).toContain("explainer −5");
    // The real announcement still ranks well above both.
    const real = score({ title: "RIL Q2 results: net profit rises 10%", publishedAt: hoursAgo(2) });
    expect(real.score - preview.score).toBe(6 + 3);
  });
});

describe("Step 4c per-source cap", () => {
  it("keeps each publisher's best candidates by score, not its newest", () => {
    // Distinct words per headline so duplicate merging leaves every story separate.
    const letters = (i: number) => String.fromCharCode(97 + (i % 26), 97 + Math.floor(i / 26));
    const w = (i: number) => `${letters(i)}corp ${letters(i)}tech ${letters(i)}group`;
    const mint = Array.from({ length: 25 }, (_, i) =>
      item({
        url: `https://www.livemint.com/m${i}`,
        // Even stories are announcements (high score) but older; odd ones are fresh market chatter.
        title: i % 2 === 0 ? `${w(i)} declares dividend` : `${w(i)} market chatter`,
        topics: [i % 2 === 0 ? "Company announcements" : "Market-moving news"],
        publishedAt: hoursAgo(i % 2 === 0 ? 20 : 1),
      }),
    );
    const cnbc = Array.from({ length: 3 }, (_, i) =>
      item({
        url: `https://www.cnbctv18.com/c${i}`,
        publisher: "CNBC TV18",
        sourceId: "cnbctv18",
        title: `${w(100 + i)} market chatter`,
        topics: ["Market-moving news"],
      }),
    );
    const ranked = scoreClusters(clean([...mint, ...cnbc], window).clusters, window);
    const { kept, dropped } = capPerSource(ranked, 20);

    const mintKept = kept.filter((r) => r.candidate.publisher === "Mint Markets");
    expect(mintKept).toHaveLength(20);
    expect(dropped).toBe(5);
    // All 13 older announcements survive; only the lowest-scoring fresh stories are cut.
    expect(mintKept.filter((r) => r.candidate.headline.includes("dividend"))).toHaveLength(13);
    // Another publisher's candidates are untouched by Mint's cap.
    expect(kept.filter((r) => r.candidate.publisher === "CNBC TV18")).toHaveLength(3);
    // Output is in rank order.
    expect(kept.map((r) => r.candidate.score)).toEqual(
      [...kept.map((r) => r.candidate.score)].sort((a, b) => b - a),
    );
  });
});

describe("Step 4a duplicates: same company, same event, different words", () => {
  const merged = (a: string, b: string) => {
    const items = [
      item({ url: "https://www.livemint.com/x1", title: a }),
      item({
        url: "https://www.cnbctv18.com/x2",
        publisher: "CNBC TV18",
        sourceId: "cnbctv18",
        title: b,
      }),
    ];
    return clean(items, window).duplicatesRemoved === 1;
  };
  it("merges rewritten reports of one event", () => {
    expect(
      merged(
        "TVS Motor Q2 results: net profit rises 52%",
        "TVS Motor net profit jumps to ₹1,377 crore in September quarter",
      ),
    ).toBe(true);
    expect(
      merged(
        "Equitas SFB MD & CEO P N Vasudevan resigns",
        "Equitas SFB shares hit 20% lower circuit as MD & CEO resigns",
      ),
    ).toBe(true);
    expect(
      merged(
        "Buzzing Stocks: Jupiter Wagons bags ₹1,140 crore order",
        "Jupiter Wagons shares gain 5% on new order win",
      ),
    ).toBe(true);
    // One-word company names and differently worded follow-ups.
    expect(
      merged(
        "Trent Q2 Results: EBITDA jumps 30%, margin beats estimates",
        "Trent Q2 Results: Cons profit jumps 25% YoY to Rs 468 crore",
      ),
    ).toBe(true);
  });
  it("keeps different companies or different events apart", () => {
    expect(
      merged("Tata Motors Q2 results: profit rises", "Tata Steel Q2 results: profit falls"),
    ).toBe(false);
    expect(merged("HDFC Bank Q2 results beat estimates", "HDFC Bank appoints new CFO")).toBe(false);
    expect(merged("Q2 results: Infosys profit rises 8%", "Q2 results: Wipro profit falls 3%")).toBe(
      false,
    );
  });
});

describe("ranking fixes from the 1 Nov 2026 live run", () => {
  it("keeps different companies apart even when one headline starts with the other's word", () => {
    const { clusters } = clean(
      [
        item({
          url: "https://economictimes.indiatimes.com/1",
          title:
            "Oil-to-chemicals business powers Reliance Industries' record quarterly net profit",
        }),
        item({
          url: "https://economictimes.indiatimes.com/2",
          title: "Indian Oil net profit triples YoY to 21,630 cr in Q2",
        }),
        item({
          url: "https://www.livemint.com/3",
          title: "Indian Oil Q2 results: profit triples on refining margins",
        }),
      ],
      window,
    );
    expect(clusters.map((c) => [c.lead.title.slice(0, 12), c.others.length])).toEqual([
      ["Oil-to-chemi", 0],
      ["Indian Oil n", 1], // the two Indian Oil reports are still one story
    ]);
  });

  it("gives the announcement bonus to company officers and regulator actions, not politics or speeches", () => {
    const bonus = (title: string) => score({ title }).rankReasons.includes("announcement +6");
    for (const title of [
      "IREDA appoints ex-REC executive Jatin Kumar Nayak as CMD",
      "Equitas SFB MD and CEO PN Vasudevan resigns",
      "Sebi bars EKI Energy, MD Dabkara, others from market; imposes penalty",
      "Ratnadeep Retail gets Sebi nod to raise funds through IPO",
      "RBI imposes monetary penalty on two co-operative banks",
      "Lending to Industry shows sharp rise in September: RBI data",
    ])
      expect(bonus(title), title).toBe(true);
    for (const title of [
      "Meghalaya minister Metbah Lyngdoh resigns as UDP loses legislators to NPP, BJP",
      "SEBI chairman says market regulator keeping eye on Tata Group developments",
      "SEBI pushes for resilient capital markets, focuses on investor protection",
      "Sebi to release FII compliance consultation paper within weeks",
    ])
      expect(bonus(title), title).toBe(false);
  });

  it("merges one regulator's rule change told in different words, but not two approvals", () => {
    const { clusters } = clean(
      [
        item({
          url: "https://www.livemint.com/1",
          title:
            "IBBI notifies new rules to shield healthy real estate projects from developer insolvency",
        }),
        item({
          url: "https://economictimes.indiatimes.com/2",
          title: "IBBI amends rules to speed up resolution of stressed real estate projects",
        }),
        item({ url: "https://www.livemint.com/3", title: "SEBI approves Ratnadeep Retail IPO" }),
        item({ url: "https://www.livemint.com/4", title: "SEBI approves Meesho share sale plan" }),
      ],
      window,
    );
    expect(clusters.map((c) => c.others.length)).toEqual([1, 0, 0]);
  });

  it("weights coverage up to 5 publishers beyond the first", () => {
    const publishers = [
      "Mint Markets",
      "CNBC TV18",
      "Moneycontrol",
      "Economic Times Markets",
      "Business Standard Markets",
      "Financial Express Markets",
    ];
    const items = publishers.map((publisher, i) =>
      item({
        url: `https://www.livemint.com/ntpc-${i}`,
        publisher,
        title: "NTPC Q2 results: net profit rises 14%",
        publishedAt: hoursAgo(20),
      }),
    );
    const [c] = scoreClusters(clean(items, window).clusters, window).map((r) => r.candidate);
    expect(c!.rankReasons).toContain("6 publishers +5");
    expect(c!.score).toBe(6 + 5 + 5 + 2);
  });
});

describe("an exchange filing and the news reports of it", () => {
  it("are one story, led by the news report's headline", () => {
    const filing = item({
      url: "https://nsearchives.nseindia.com/corporate/INFY_1.pdf",
      title: "Infosys Limited - Outcome of Board Meeting",
      publisher: "NSE",
      sourceId: "official-nse",
      method: "official",
      publishedAt: new Date(now - 3 * 3_600_000).toISOString(),
    });
    const report = item({
      url: "https://www.livemint.com/infosys-buyback",
      title: "Infosys announces Rs 18,000 crore share buyback",
      publishedAt: new Date(now - 2 * 3_600_000).toISOString(),
    });
    const other = item({
      url: "https://www.livemint.com/tcs-order",
      title: "TCS wins Rs 2,000 crore order from a UK bank",
    });
    const { clusters } = clean([filing, report, other], window);
    expect(clusters).toHaveLength(2);
    const infosys = clusters.find((c) => /Infosys/.test(c.lead.title))!;
    expect(infosys.lead.title).toBe("Infosys announces Rs 18,000 crore share buyback");
    expect(infosys.others.map((o) => o.publisher)).toEqual(["NSE"]);
  });

  it("stay apart when the report is about another company or another event", () => {
    const filing = item({
      url: "https://nsearchives.nseindia.com/corporate/INFY_2.pdf",
      title: "Infosys Limited - Financial Results",
      publisher: "NSE",
      sourceId: "official-nse",
      method: "official",
    });
    const order = item({
      url: "https://www.livemint.com/infosys-order",
      title: "Infosys bags Rs 1,500 crore order from European bank",
    });
    expect(clean([filing, order], window).clusters).toHaveLength(2);
  });
});

describe("Google News trending points", () => {
  it("adds points to a story Google News shows, matched by most of its headline words", () => {
    const ranked = scoreClusters(
      clean(
        [
          item({
            url: "https://www.livemint.com/x",
            title: "Infosys announces Rs 18,000 crore share buyback",
          }),
          item({
            url: "https://www.livemint.com/y",
            title: "TCS wins Rs 2,000 crore order from UK bank",
          }),
        ],
        window,
      ).clusters,
      window,
    );
    const before = ranked.map((r) => r.candidate.score);
    expect(
      addTrending(ranked, ["Infosys announces ₹18,000 crore buyback", "Gold prices today"]),
    ).toBe(1);
    const infosys = ranked.find((r) => /Infosys/.test(r.candidate.headline))!;
    expect(infosys.candidate.score).toBe(before[ranked.indexOf(infosys)]! + 4);
    expect(infosys.candidate.rankReasons).toContain("trending on Google News +4");
  });
});
