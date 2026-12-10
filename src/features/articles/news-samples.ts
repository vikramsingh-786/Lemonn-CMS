/**
 * Filler stories for the news test pages (/news), shown after the real test-published articles so
 * the layout can be judged with a full page. Every company and figure here is made up; they are
 * never sent anywhere and never stored. They carry no label on the page, on purpose.
 */

export type SampleStory = {
  slug: string;
  headline: string;
  summary: string;
  category: string;
  /** Shown as published this many hours before the page loads. */
  hoursAgo: number;
  /** The banner's caption and gradient (a drawn stand-in for a generated picture). */
  banner: { caption: string; from: string; to: string };
  tags: string[];
  /** The publisher credited in the source line. */
  publisher: string;
  /** Body in the editor's Markdown subset: the story, Key takeaways and FAQs. */
  body: string;
};

const faqs = (items: [string, string][]) =>
  `## FAQs\n\n${items.map(([q, a]) => `### ${q}\n\n${a}`).join("\n\n")}`;

export const SAMPLE_STORIES: readonly SampleStory[] = [
  {
    slug: "acme-power-q2-profit-rises-38-percent",
    headline: "Acme Power Q2 Net Profit Rises 38% to Rs 412 Crore; Board Declares Rs 4 Dividend",
    summary:
      "Acme Power reported a 38% rise in second-quarter net profit to Rs 412 crore on higher power demand, and its board declared an interim dividend of Rs 4 per share.",
    category: "Company announcements",
    hoursAgo: 60,
    banner: { caption: "Acme Power Q2 results", from: "#1e3a5f", to: "#0b1626" },
    tags: ["Acme Power", "Q2 results", "Dividend"],
    publisher: "Business Daily",
    body: [
      "Acme Power Ltd reported a net profit of Rs 412 crore for the quarter ended September 30, up 38% from Rs 298 crore a year earlier, according to the company's filing with BSE.",
      "Revenue from operations rose 21% to Rs 3,180 crore, driven by higher electricity demand and two new solar plants that started operating during the quarter, the company said.",
      "## Dividend and record date\n\nThe board declared an interim dividend of **Rs 4 per share**. The record date for the dividend is November 14, and the payment will be made within 30 days, the filing said.",
      "## Key takeaways\n\n- Acme Power's Q2 net profit rose 38% to Rs 412 crore.\n- Revenue from operations grew 21% to Rs 3,180 crore.\n- The board declared an interim dividend of Rs 4 per share.\n- The record date for the dividend is November 14.",
      faqs([
        [
          "How much did Acme Power earn in Q2?",
          "Acme Power reported a net profit of Rs 412 crore for the September quarter, up 38% from a year earlier.",
        ],
        [
          "What drove the growth?",
          "The company said higher electricity demand and two new solar plants that started operating during the quarter lifted revenue.",
        ],
        ["How much is the dividend?", "The board declared an interim dividend of Rs 4 per share."],
        ["What is the record date?", "The record date for the interim dividend is November 14."],
        [
          "Where was this announced?",
          "Acme Power disclosed its results and the dividend in a filing with BSE.",
        ],
      ]),
    ].join("\n\n"),
  },
  {
    slug: "northwind-finance-ipo-price-band",
    headline: "Northwind Finance IPO Opens Next Week With Price Band of Rs 210 to Rs 222",
    summary:
      "Northwind Finance has set a price band of Rs 210 to Rs 222 for its Rs 1,250 crore initial public offering, which opens for subscription on Monday.",
    category: "IPO",
    hoursAgo: 66,
    banner: { caption: "Northwind Finance IPO", from: "#3b3b4f", to: "#14141c" },
    tags: ["Northwind Finance", "IPO", "Price band"],
    publisher: "Markets Wire",
    body: [
      "Northwind Finance Ltd has fixed a price band of Rs 210 to Rs 222 per share for its initial public offering, according to the red herring prospectus filed with SEBI.",
      "The Rs 1,250 crore issue includes a fresh issue of Rs 800 crore and an offer for sale of Rs 450 crore by existing shareholders. It opens on Monday and closes on Wednesday.",
      "## Lot size and allocation\n\nInvestors can bid for a minimum of 67 shares and in multiples of that thereafter. Half of the issue is reserved for qualified institutional buyers, 15% for non-institutional investors and 35% for retail investors.",
      "## Key takeaways\n\n- The price band is Rs 210 to Rs 222 per share.\n- The issue size is Rs 1,250 crore, including an offer for sale of Rs 450 crore.\n- The minimum bid is 67 shares.\n- Retail investors have a 35% reservation.",
      faqs([
        [
          "What is the price band of the Northwind Finance IPO?",
          "The price band is Rs 210 to Rs 222 per share.",
        ],
        [
          "How big is the issue?",
          "The issue is Rs 1,250 crore: a fresh issue of Rs 800 crore and an offer for sale of Rs 450 crore.",
        ],
        ["When does it open and close?", "The issue opens on Monday and closes on Wednesday."],
        [
          "What is the minimum bid?",
          "Investors can bid for a minimum of 67 shares and in multiples of 67.",
        ],
        [
          "How much is reserved for retail investors?",
          "35% of the issue is reserved for retail investors.",
        ],
      ]),
    ].join("\n\n"),
  },
  {
    slug: "blue-river-bank-raises-fd-rates",
    headline: "Blue River Bank Raises Fixed Deposit Rates by Up to 25 Basis Points",
    summary:
      "Blue River Bank raised interest rates on fixed deposits below Rs 3 crore by up to 25 basis points, effective from Friday.",
    category: "Regulatory news",
    hoursAgo: 72,
    banner: { caption: "FD rates up 25 bps", from: "#14532d", to: "#052e16" },
    tags: ["Blue River Bank", "FD rates"],
    publisher: "Money Times",
    body: [
      "Blue River Bank has raised interest rates on fixed deposits below Rs 3 crore by up to 25 basis points, the bank said in a statement on Thursday. The new rates take effect on Friday.",
      "General customers will now earn up to 7.25% a year on deposits of one to two years, up from 7.00%. Senior citizens get an additional 50 basis points on all tenures, the bank said.",
      "## Key takeaways\n\n- Fixed deposit rates rise by up to 25 basis points.\n- The top rate for general customers is 7.25% for one to two years.\n- Senior citizens get an extra 50 basis points.\n- The new rates apply from Friday.",
      faqs([
        [
          "By how much has Blue River Bank raised FD rates?",
          "The bank raised rates on fixed deposits below Rs 3 crore by up to 25 basis points.",
        ],
        [
          "What is the highest rate now?",
          "General customers can earn up to 7.25% a year on deposits of one to two years.",
        ],
        [
          "Do senior citizens get more?",
          "Yes. Senior citizens get an additional 50 basis points on all tenures.",
        ],
        ["When do the new rates apply?", "The new rates take effect from Friday."],
        ["Which deposits are covered?", "The change applies to fixed deposits below Rs 3 crore."],
      ]),
    ].join("\n\n"),
  },
  {
    slug: "orbit-motors-november-sales",
    headline: "Orbit Motors November Sales Rise 12% to 1.4 Lakh Units",
    summary:
      "Orbit Motors sold 1.4 lakh vehicles in November, 12% more than a year earlier, helped by strong demand for its compact SUVs.",
    category: "Market-moving news",
    hoursAgo: 80,
    banner: { caption: "Orbit Motors sales up 12%", from: "#7c2d12", to: "#2a0f05" },
    tags: ["Orbit Motors", "Auto sales"],
    publisher: "Auto Desk",
    body: [
      "Orbit Motors Ltd sold 1,40,200 vehicles in November, up 12% from 1,25,180 a year earlier, the company said in a filing with NSE on Monday.",
      "Domestic sales rose 10% to 1,18,900 units, while exports grew 24% to 21,300 units. Compact SUVs made up nearly half of domestic sales, the company said.",
      "## Key takeaways\n\n- Total November sales rose 12% to 1,40,200 units.\n- Domestic sales grew 10% to 1,18,900 units.\n- Exports rose 24% to 21,300 units.",
      faqs([
        [
          "How many vehicles did Orbit Motors sell in November?",
          "Orbit Motors sold 1,40,200 vehicles in November, up 12% from a year earlier.",
        ],
        ["How did domestic sales do?", "Domestic sales rose 10% to 1,18,900 units."],
        ["How did exports do?", "Exports grew 24% to 21,300 units."],
        [
          "Which models drove demand?",
          "The company said compact SUVs made up nearly half of its domestic sales.",
        ],
        [
          "Where were the numbers reported?",
          "Orbit Motors reported its November sales in a filing with NSE.",
        ],
      ]),
    ].join("\n\n"),
  },
  {
    slug: "greenleaf-mutual-fund-nfo",
    headline: "Greenleaf Mutual Fund Launches Nifty Midcap Index Fund NFO",
    summary:
      "Greenleaf Mutual Fund has launched a new fund offer for an index fund tracking the Nifty Midcap 150, open until December 19.",
    category: "Funds and investments",
    hoursAgo: 96,
    banner: { caption: "Greenleaf midcap NFO", from: "#365314", to: "#14200a" },
    tags: ["Greenleaf Mutual Fund", "NFO", "Index fund"],
    publisher: "Fund Watch",
    body: [
      "Greenleaf Mutual Fund has launched a new fund offer for the Greenleaf Nifty Midcap 150 Index Fund, an open-ended scheme that tracks the Nifty Midcap 150 index, according to the scheme document filed with SEBI.",
      "The NFO opened on Wednesday and closes on December 19. The minimum investment is Rs 500, and investors can also start a SIP of Rs 100 a month, the fund house said.",
      "## Key takeaways\n\n- The fund tracks the Nifty Midcap 150 index.\n- The NFO closes on December 19.\n- The minimum investment is Rs 500; SIPs start at Rs 100 a month.",
      faqs([
        ["What does the new fund invest in?", "The scheme tracks the Nifty Midcap 150 index."],
        ["When does the NFO close?", "The new fund offer closes on December 19."],
        ["What is the minimum investment?", "The minimum investment is Rs 500."],
        ["Can I invest through a SIP?", "Yes. SIPs start at Rs 100 a month, the fund house said."],
        [
          "Is it open-ended?",
          "Yes. It is an open-ended index fund, according to the scheme document.",
        ],
      ]),
    ].join("\n\n"),
  },
];

/** A sample's publish time as ISO, `hoursAgo` hours before `now`. */
export const sampleAt = (s: SampleStory, now = Date.now()) =>
  new Date(now - s.hoursAgo * 3_600_000).toISOString();

export const findSample = (slug: string) => SAMPLE_STORIES.find((s) => s.slug === slug) ?? null;
