// The topic filter on real titles from the publishers' news sitemaps (1 Nov 2026).
import { describe, expect, it } from "vitest";
import { TOPICS, classifyTopics } from "@/features/research/topics";

const on = (title: string, url: string, tags = "") => classifyTopics(title, tags, url).length > 0;

describe("classifyTopics", () => {
  it("keeps finance stories the old keyword list dropped", () => {
    const kept: [string, string][] = [
      [
        "Gold tumbles ₹3,200 to 10-month low of ₹1.42 lakh/10gm in Delhi",
        "https://www.cnbctv18.com/market/gold-tumbles-19700000.htm",
      ],
      [
        "Time to be cautious in the market: 5 large-cap stocks with upside",
        "https://economictimes.indiatimes.com/markets/stocks/news/x/articleshow/1.cms",
      ],
      [
        "US bonds rally, sending yields to biggest monthly decline since 2023",
        "https://economictimes.indiatimes.com/markets/bonds/x/articleshow/2.cms",
      ],
      [
        "Yes Bank under pressure: Axis Trustee may seek contempt action over AT1 bonds",
        "https://www.cnbctv18.com/business/yes-bank-at1-19700001.htm",
      ],
      [
        "Govt hikes windfall tax on diesel, ATF exports; petrol levy cut to zero",
        "https://www.moneycontrol.com/news/business/economy/windfall-tax-1.html",
      ],
      [
        "GST reforms: Easier registration for small e-commerce sellers",
        "https://economictimes.indiatimes.com/news/economy/policy/gst/articleshow/3.cms",
      ],
      [
        "Garware Hi-Tech doubles investors’ money in 1 year!",
        "https://www.livemint.com/market/stock-market-news/garware-1.html",
      ],
      [
        "Old or new tax regime? Your ability to claim Rs 8 lakh in deductions",
        "https://economictimes.indiatimes.com/wealth/tax/x/articleshow/4.cms",
      ],
      [
        "Muthoot Finance Q2 cons profit jumps 36% YoY to Rs 3,278 crore",
        "https://economictimes.indiatimes.com/markets/stocks/earnings/x/articleshow/6.cms",
      ],
      [
        "US Jobs Pickup May Keep Fed on Track to Hike Rates Again",
        "https://www.bloomberg.com/news/articles/2026-10-31/us-jobs",
      ],
      [
        "HDFC Large Cap Fund turns Rs 10,000 monthly SIP to over Rs 8 crore",
        "https://www.moneycontrol.com/news/business/mutual-funds/hdfc-1.html",
      ],
    ];
    for (const [title, url] of kept) expect(on(title, url), title).toBe(true);
  });

  it("drops non-finance stories the old keyword list kept", () => {
    const dropped: [string, string][] = [
      [
        "What Marco Rubio said on Iran, Trump’s military options, Pakistan-Afghan talks",
        "https://www.livemint.com/news/world/rubio-1.html",
      ],
      [
        "UP CEO's X handle apologises after controversial reply to AAP leader",
        "https://economictimes.indiatimes.com/news/politics-and-nation/x/articleshow/7.cms",
      ],
      [
        "Tamil Nadu liquor prices to rise by Rs 10 as TASMAC issues new circular",
        "https://www.cnbctv18.com/india/tasmac-19700002.htm",
      ],
      [
        "What awaits the fate of suspension of operations agreement in Manipur after expiry?",
        "https://www.livemint.com/news/india/manipur-1.html",
      ],
      [
        "Court discharges former drug regulator in corruption case",
        "https://economictimes.indiatimes.com/news/india/x/articleshow/8.cms",
      ],
      [
        "A janitor was told he’d never be employed anywhere in USA. He now earns in dollars",
        "https://economictimes.indiatimes.com/magazines/x/articleshow/9.cms",
      ],
      [
        "Manisha Bhanwala targets 2028 Olympics medal after historic World Championships gold",
        "https://economictimes.indiatimes.com/news/sports/x/articleshow/10.cms",
      ],
      [
        "Omar Abdullah marries journalist, shares pictures of ‘new journey’",
        "https://www.moneycontrol.com/news/india/omar-1.html",
      ],
      [
        "Feeling fed up? Take a sip of this herbal tea",
        "https://www.livemint.com/news/trends/tea-1.html",
      ],
    ];
    for (const [title, url] of dropped) expect(on(title, url), title).toBe(false);
  });

  it("keeps IPO news under its own topic (3 Dec 2026: every IPO headline was dropped)", () => {
    const url = "https://www.livemint.com/market/ipo/x-1.html";
    for (const title of [
      "Meesho IPO subscribed 12 times on day 3; GMP signals 30% listing gain",
      "Lenskart IPO allotment status: how to check online",
      "Tata Capital shares list at 5% premium over IPO price",
      "Indo-MIM lists at 45% premium; shares make strong market debut",
      "Truhome Finance files DRHP with SEBI for Rs 3,000 crore issue",
      "Emmvee Photovoltaic sets price band at Rs 206-217 per share",
    ])
      expect(classifyTopics(title, "", url), title).toContain("IPO");
    // Not IPO: land allotment, property listings.
    for (const title of [
      "State cancels land allotment to private university",
      "Mumbai property listings rise 12% in October",
    ])
      expect(classifyTopics(title, "", url), title).not.toContain("IPO");
  });

  it("keeps market and macro headlines the keyword list missed (3 Dec 2026)", () => {
    const url = "https://www.moneycontrol.com/news/business/markets/x-1.html";
    for (const title of [
      "Rupee hits record low of 89 against dollar",
      "Asian markets mixed ahead of China data",
      "DIIs buy Rs 4,000 crore as FIIs sell",
      "Vishal Mega Mart shares tumble after Rs 10,488 crore block deal",
      "India VIX jumps 8% as volatility returns",
      "Hindustan Copper, RBL Bank in F&O ban list",
      "HDFC Bank to trade ex-dividend on June 27",
      "STT hike: what changes for futures traders",
    ])
      expect(on(title, url), title).toBe(true);
  });

  it("drops personal finance and education that Lemonn's news feed doesn't cover", () => {
    const url =
      "https://economictimes.indiatimes.com/wealth/personal-finance-news/x/articleshow/5.cms";
    for (const title of [
      "Has EPFO extended ECR filing deadline from October 31, 2026?",
      "PPF interest rate unchanged for January-March quarter",
      "Best FD rates for senior citizens this week",
      "Candlestick patterns for beginners: a trading guide",
    ])
      expect(on(title, url), title).toBe(false);
    expect(TOPICS.map((t) => t.name)).not.toContain("Trading education");
  });

  it("counts keyword tags only for stories in a business section", () => {
    const tags = "Breaking news live updates, Sensex, Nifty, RBI";
    expect(
      on(
        "Breaking News Highlights: Central team tours cyclone-hit Andhra",
        "https://economictimes.indiatimes.com/news/india/live/articleshow/11.cms",
        tags,
      ),
    ).toBe(false);
    expect(
      on(
        "Dubai Global Village to celebrate UAE Flag Day with 1000 drones",
        "https://www.livemint.com/news/world/dubai-1.html",
        "AED to INR, rupee falls",
      ),
    ).toBe(false);
    expect(
      on(
        "Gold, Silver: what happened with precious metals this week?",
        "https://www.livemint.com/market/commodities/gold-1.html",
        "gold prices, MCX gold rate",
      ),
    ).toBe(true);
    expect(
      on(
        "Reliance vs Jio: which one to own?",
        "https://www.livemint.com/market/stock-market-news/ril-1.html",
        "Reliance Industries share price target",
      ),
    ).toBe(true);
  });

  it("drops whole non-finance sections even when the title matches", () => {
    expect(
      on(
        "Sensex rally lifts mood at the stadium",
        "https://www.moneycontrol.com/news/sports/cricket/x-1.html",
      ),
    ).toBe(false);
    expect(
      on(
        "Inflation hits city vegetable markets",
        "https://www.moneycontrol.com/news/city/x-1.html",
      ),
    ).toBe(false);
  });
});
