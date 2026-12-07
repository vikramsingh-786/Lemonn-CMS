import { describe, expect, it, vi } from "vitest";
import { bodyHtml, buildPost, slugOf } from "@/features/articles/wordpress";
import { describeFailure, pushPost, WordPressError } from "@/features/articles/wordpress-api";

vi.mock("server-only", () => ({}));

const config = {
  categoryIds: [465],
  status: "draft" as const,
  disclaimer: "Not investment advice.",
};
const target = {
  url: "https://example.com/wordpress",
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
    const post = buildPost(article, { story }, config);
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
    expect(buildPost(article, { story }, { ...config, categoryIds: [] })).not.toHaveProperty(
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

describe("pushPost", () => {
  const post = buildPost(article, { story }, config);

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
  const post = buildPost(article, { story }, config);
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
