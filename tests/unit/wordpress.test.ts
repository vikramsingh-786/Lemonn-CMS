import { describe, expect, it, vi } from "vitest";
import {
  bodyHtml,
  buildFields,
  buildPost,
  slugOf,
  sourceLine,
  sourcesHtml,
} from "@/features/articles/wordpress";
import { describeFailure, pushPost, WordPressError } from "@/features/articles/wordpress-api";

import type { EvidenceRecord } from "@/features/research/types";

vi.mock("server-only", () => ({}));

const config = {
  postType: "posts",
  categoryIds: [465],
  status: "draft" as const,
  disclaimer: "Not investment advice.",
};
const target = {
  url: "https://example.com/wordpress",
  postType: "posts",
  username: "editor",
  appPassword: "abcd efgh ijkl mnop",
};

const story = {
  headline: "IREDA QIP: Board approves proposal to raise funds up to ₹2,994 crore",
  url: "https://www.cnbctv18.com/market/ireda-qip.htm",
  publisher: "CNBC TV18",
  publishedAt: null,
  claims: [],
  evidence: [],
};

/** What verification used for the draft: none here (the source line names only the publisher). */
const draft = { officialEvidenceUrls: [] as string[], secondaryEvidenceUrls: [] as string[] };

const article = {
  headline: "IREDA board approves QIP of up to ₹2,994 crore",
  summary: "The board approved raising funds through a QIP.",
  body: "## What was approved\n\nThe board approved a **QIP** of up to ₹2,994 crore.\n\n- Floor price later\n- Promoter dilution *capped*",
};

/** A fetch that answers each call with the next response and records the requests. */
function fakeFetch(...answers: { status: number; body?: unknown }[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const a = answers.shift()!;
    return new Response(a.body === undefined ? null : JSON.stringify(a.body), { status: a.status });
  });
  return { fn: fn as unknown as typeof fetch, calls };
}

describe("bodyHtml", () => {
  it("turns the editor's Markdown subset into HTML", () => {
    expect(bodyHtml(article.body)).toBe(
      [
        "<h2>What was approved</h2>",
        "<p>The board approved a <strong>QIP</strong> of up to ₹2,994 crore.</p>",
        "<ul><li>Floor price later</li><li>Promoter dilution <em>capped</em></li></ul>",
      ].join("\n"),
    );
  });

  it("escapes everything, so text can never become markup", () => {
    expect(bodyHtml('Profit <script>alert("x")</script> & more')).toBe(
      "<p>Profit &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; more</p>",
    );
  });
});

describe("buildPost", () => {
  it("adds the source credit and disclaimer, in the configured status and categories", () => {
    const post = buildPost(article, { story, draft }, config);
    expect(post).toMatchObject({
      title: article.headline,
      excerpt: article.summary,
      slug: "ireda-board-approves-qip-of-up-to-rs-2994-crore",
      status: "draft",
      categories: [465],
    });
    expect(post.content).toContain(
      '<a href="https://www.cnbctv18.com/market/ireda-qip.htm" rel="nofollow noopener">CNBC TV18</a>',
    );
    expect(post.content.endsWith("<p><em>Not investment advice.</em></p>")).toBe(true);
  });

  it("leaves categories to WordPress when none are set", () => {
    expect(buildPost(article, { story, draft }, { ...config, categoryIds: [] })).not.toHaveProperty(
      "categories",
    );
  });

  it("keeps slugs short and ASCII", () => {
    const slug = slugOf(`Sensex jumps 2% as ${"very ".repeat(30)}long headline`);
    expect(slug.length).toBeLessThanOrEqual(80);
    expect(slug).toMatch(/^sensex-jumps-2-percent-as-very/);
    expect(slug).not.toMatch(/-$/);
  });
});

describe("sourceLine", () => {
  const evidence = [
    {
      id: "c1-e1",
      kind: "primary",
      organisation: "Reserve Bank of India",
      url: "https://rbi.org.in/press/1",
    },
    { id: "c1-e2", kind: "primary", organisation: "SEBI", url: "https://sebi.gov.in/c/2" },
    { id: "c1-e3", kind: "secondary", organisation: "Mint", url: "https://livemint.com/a" },
  ] as unknown as EvidenceRecord[];
  const withEvidence = { ...story, evidence };
  const credit =
    '<a href="https://www.cnbctv18.com/market/ireda-qip.htm" rel="nofollow noopener">CNBC TV18</a>';

  it("names the official organisations whose own documents confirmed the facts", () => {
    expect(
      sourceLine({
        story: withEvidence,
        draft: {
          officialEvidenceUrls: ["https://rbi.org.in/press/1", "https://sebi.gov.in/c/2"],
          secondaryEvidenceUrls: ["https://livemint.com/a"],
        },
      }),
    ).toBe(
      `<p><em>Source: ${credit}, and official documents from Reserve Bank of India and SEBI.</em></p>`,
    );
  });

  it("says news reports, never official filings, when only news supported the story", () => {
    const line = sourceLine({
      story: withEvidence,
      draft: { officialEvidenceUrls: [], secondaryEvidenceUrls: ["https://livemint.com/a"] },
    });
    expect(line).toBe(`<p><em>Source: ${credit}, and other news reports.</em></p>`);
    expect(line).not.toMatch(/official/);
  });

  it("names only the publisher when nothing else was used, and escapes names", () => {
    expect(sourceLine({ story, draft })).toBe(`<p><em>Source: ${credit}.</em></p>`);
    const odd = [{ ...evidence[0]!, organisation: "A&B <Ltd>" }];
    expect(
      sourceLine({
        story: { ...story, evidence: odd },
        draft: { officialEvidenceUrls: ["https://rbi.org.in/press/1"], secondaryEvidenceUrls: [] },
      }),
    ).toContain("official documents from A&amp;B &lt;Ltd&gt;.");
  });
});

describe("sourcesHtml", () => {
  const evidence = [
    {
      kind: "primary",
      organisation: "Reserve Bank of India",
      url: "https://rbi.org.in/press/1",
      title: "RBI cancels Certificate of Registration of 36 NBFCs",
    },
    { kind: "primary", organisation: "SEBI", url: "https://sebi.gov.in/c/2", title: "" },
    { kind: "primary", organisation: "SEBI", url: "https://sebi.gov.in/c/3", title: "Unused" },
    { kind: "secondary", organisation: "Mint", url: "https://livemint.com/a", title: "Mint" },
  ] as unknown as EvidenceRecord[];

  it("links each official document the draft used, never news or unused pages", () => {
    const html = sourcesHtml({
      story: { ...story, evidence },
      draft: {
        officialEvidenceUrls: ["https://rbi.org.in/press/1", "https://sebi.gov.in/c/2"],
        secondaryEvidenceUrls: ["https://livemint.com/a"],
      },
    });
    expect(html).toBe(
      '<h2>Sources</h2>\n<ul><li><a href="https://rbi.org.in/press/1" rel="noopener">RBI cancels Certificate of Registration of 36 NBFCs</a> (Reserve Bank of India)</li>' +
        '<li><a href="https://sebi.gov.in/c/2" rel="noopener">SEBI</a> (SEBI)</li></ul>',
    );
  });

  it("is empty with no official document, and the post then carries only the credit line", () => {
    expect(sourcesHtml({ story, draft })).toBe("");
    expect(buildPost(article, { story, draft }, config).content).not.toContain("<h2>Sources</h2>");
  });
});

describe("pushPost", () => {
  const post = buildPost(article, { story, draft }, config);

  it("creates a post with Basic auth on the REST API", async () => {
    const { fn, calls } = fakeFetch({
      status: 201,
      body: { id: 9001, link: "https://example.com/wordpress/?p=9001", status: "draft" },
    });
    expect(await pushPost(target, post, null, fn)).toEqual({
      postId: 9001,
      link: "https://example.com/wordpress/?p=9001",
      status: "draft",
      created: true,
      fieldsSaved: null,
    });
    expect(calls[0]!.url).toBe("https://example.com/wordpress/wp-json/wp/v2/posts");
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(
      `Basic ${Buffer.from("editor:abcd efgh ijkl mnop").toString("base64")}`,
    );
    expect(JSON.parse(calls[0]!.init.body as string)).toMatchObject({ status: "draft" });
  });

  it("updates the existing post", async () => {
    const { fn, calls } = fakeFetch({
      status: 200,
      body: { id: 9001, link: "l", status: "draft" },
    });
    expect((await pushPost(target, post, 9001, fn)).created).toBe(false);
    expect(calls[0]!.url).toBe("https://example.com/wordpress/wp-json/wp/v2/posts/9001");
    // A post someone published stays published, and its address stays: no status, no slug.
    const sent = JSON.parse(calls[0]!.init.body as string);
    expect(sent).not.toHaveProperty("status");
    expect(sent).not.toHaveProperty("slug");
    expect(sent).toMatchObject({ title: post.title, content: post.content, excerpt: post.excerpt });
  });

  it("creates a new post when the old one was deleted in WordPress", async () => {
    const { fn, calls } = fakeFetch(
      { status: 404, body: { code: "rest_post_invalid_id" } },
      { status: 201, body: { id: 9002, link: "l2", status: "draft" } },
    );
    expect(await pushPost(target, post, 9001, fn)).toMatchObject({ postId: 9002, created: true });
    expect(calls.map((c) => c.url.split("/wp-json")[1])).toEqual([
      "/wp/v2/posts/9001",
      "/wp/v2/posts",
    ]);
    // Made again in full: as a draft, with its slug.
    expect(JSON.parse(calls[1]!.init.body as string)).toMatchObject({
      status: "draft",
      slug: post.slug,
    });
  });

  it("explains failures in plain words, without the response body", async () => {
    const { fn } = fakeFetch({
      status: 401,
      body: { code: "incorrect_password", message: "secret detail" },
    });
    const error = await pushPost(target, post, null, fn).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WordPressError);
    expect((error as WordPressError).message).toMatch(
      /refused the username or application password/,
    );
    expect((error as WordPressError).message).not.toContain("secret detail");
  });

  it("logs what answered a 403, without the credentials", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const fn = vi.fn(
      async () =>
        new Response("<html><title>Access denied</title></html>", {
          status: 403,
          headers: { server: "cloudflare", "cf-ray": "abc123-BOM", "content-type": "text/html" },
        }),
    ) as unknown as typeof fetch;
    await expect(pushPost(target, post, null, fn)).rejects.toThrow(
      /firewall in front of WordPress/,
    );
    const logged = JSON.stringify(log.mock.calls);
    expect(logged).toContain("cloudflare");
    expect(logged).toContain("abc123-BOM");
    expect(logged).toContain("Access denied");
    expect(logged).not.toContain("ijkl");
    log.mockRestore();
  });

  it("names itself to the site", async () => {
    const { fn, calls } = fakeFetch({ status: 201, body: { id: 1, link: "l", status: "draft" } });
    await pushPost(target, post, null, fn);
    expect((calls[0]!.init.headers as Record<string, string>)["User-Agent"]).toMatch(
      /^LemonnNewsCMS\//,
    );
  });

  it("reports an unreachable site", async () => {
    const fn = vi.fn(async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    await expect(pushPost(target, post, null, fn)).rejects.toThrow(/Couldn't reach WordPress/);
  });
});

describe("describeFailure", () => {
  it("names the likely fix", () => {
    expect(describeFailure(403, "rest_cannot_create")).toMatch(/Editor or Administrator/);
    expect(describeFailure(403)).toMatch(/firewall in front of WordPress/);
    expect(describeFailure(403, "rest_cannot_assign_term")).toBe(
      "WordPress refused the request (403, rest_cannot_assign_term).",
    );
    expect(describeFailure(400, "rest_invalid_param")).toMatch(/WORDPRESS_CATEGORY_IDS/);
    expect(describeFailure(404)).toMatch(/WORDPRESS_URL/);
  });
});

describe("sending from the admin's browser", () => {
  const post = buildPost(article, { story, draft }, config);
  const asBrowser = async (run: () => Promise<void>) => {
    vi.stubGlobal("window", {});
    try {
      await run();
    } finally {
      vi.unstubAllGlobals();
    }
  };

  it("tells the admin to connect to the VPN when WordPress can't be reached", () =>
    asBrowser(async () => {
      const fn = vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }) as unknown as typeof fetch;
      await expect(pushPost(target, post, null, fn)).rejects.toThrow(/company VPN/);
    }));

  it("sends no User-Agent and never the browser's cookies", () =>
    asBrowser(async () => {
      const { fn, calls } = fakeFetch({ status: 201, body: { id: 1, link: "l", status: "draft" } });
      await pushPost(target, post, null, fn);
      expect(calls[0]!.init.headers).not.toHaveProperty("User-Agent");
      expect(calls[0]!.init.credentials).toBe("omit");
    }));

  it("asks for the login again on a 401", () => {
    expect(describeFailure(401, "incorrect_password", true)).toMatch(/enter it again/);
    expect(describeFailure(403, undefined, true)).toMatch(/company VPN/);
  });
});

describe("the lemonn_news post type", () => {
  const news = { ...config, postType: "lemonn_news" };
  const newsTarget = { ...target, postType: "lemonn_news" };
  const seoArticle = {
    ...article,
    seoTitle: "IREDA QIP of ₹2,994 crore approved",
    seoDescription: "IREDA's board approved a QIP.",
    tags: ["IREDA", "QIP"],
    category: "Company announcements",
  };

  it("sends no categories taxonomy (the post type has none); the category and SEO go as ACF fields", () => {
    expect(buildPost(article, { story, draft }, news)).not.toHaveProperty("categories");
    expect(buildFields(seoArticle, news)).toEqual({
      category: "Company announcements",
      seo: {
        title: "IREDA QIP of ₹2,994 crore approved",
        description: "IREDA's board approved a QIP.",
        keywords: "IREDA, QIP",
      },
    });
    expect(buildFields(seoArticle, config)).toEqual({});
  });

  it("creates the post under /wp/v2/lemonn_news, then writes the fields through ACF's REST API", async () => {
    const { fn, calls } = fakeFetch(
      {
        status: 201,
        body: {
          id: 77,
          link: "https://example.com/wordpress/index.php/lemonn_news/x/",
          status: "draft",
        },
      },
      { status: 200, body: { id: 77, acf: { category: "markets" } } },
    );
    const fields = buildFields(seoArticle, news);
    const result = await pushPost(
      newsTarget,
      buildPost(article, { story, draft }, news),
      null,
      fn,
      fields,
    );
    expect(result).toMatchObject({ postId: 77, created: true, fieldsSaved: true });
    expect(calls.map((c) => c.url.split("/wordpress")[1])).toEqual([
      "/wp-json/wp/v2/lemonn_news",
      "/wp-json/wp/v2/lemonn_news/77",
    ]);
    expect(JSON.parse(calls[1]!.init.body as string)).toEqual({ acf: fields });
  });

  it("falls back to the ACF to REST-API plugin when the field group isn't in the REST API", async () => {
    const { fn, calls } = fakeFetch(
      { status: 201, body: { id: 77, link: "l", status: "draft" } },
      { status: 200, body: { id: 77 } }, // no acf: WordPress ignored the fields
      { status: 200, body: { acf: {} } },
    );
    const fields = buildFields(seoArticle, news);
    const result = await pushPost(
      newsTarget,
      buildPost(article, { story, draft }, news),
      null,
      fn,
      fields,
    );
    expect(result).toMatchObject({ postId: 77, fieldsSaved: true });
    expect(calls.map((c) => c.url.split("/wordpress")[1])).toEqual([
      "/wp-json/wp/v2/lemonn_news",
      "/wp-json/wp/v2/lemonn_news/77",
      "/wp-json/acf/v3/lemonn_news/77",
    ]);
    expect(JSON.parse(calls[2]!.init.body as string)).toEqual({ fields });
  });

  it("keeps the post when the fields can't be saved, and says why", async () => {
    const { fn } = fakeFetch(
      { status: 201, body: { id: 78, link: "l", status: "draft" } },
      { status: 200, body: { id: 78 } },
      { status: 404, body: { code: "rest_no_route" } },
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    const result = await pushPost(
      newsTarget,
      buildPost(article, { story, draft }, news),
      null,
      fn,
      buildFields(seoArticle, news),
    );
    expect(result).toMatchObject({ postId: 78, fieldsSaved: false });
    expect(result.fieldsError).toMatch(/Show in REST API/);
    vi.restoreAllMocks();
  });

  it("names the post type when WordPress doesn't know it", () => {
    expect(describeFailure(404, "rest_no_route", true, "lemonn_news")).toMatch(
      /no "lemonn_news" post type/,
    );
  });
});
