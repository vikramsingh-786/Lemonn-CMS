// The Mac publisher (scripts/publisher.ts): sends the CMS's next article to WordPress from a
// machine on the company VPN and reports what WordPress answered.
import { describe, expect, it, vi } from "vitest";
import { publisherAuthorized } from "@/lib/cron-auth";
import { check, readSettings, sendJob } from "../../scripts/publisher.ts";

const settings = {
  cms: "https://cms.test",
  token: "t".repeat(40),
  username: "lemonn-cms",
  appPassword: "abcd efgh",
};

const job = (over: object = {}) => ({
  id: "6f1c2a8e-1111-4222-8333-944445555666",
  version: 3,
  headline: "SEBI eases rules",
  test: false,
  prepared: {
    url: "https://wp.lemonn.test",
    postType: "lemonn_news",
    post: {
      title: "SEBI eases rules",
      content: "<p>x</p>",
      excerpt: "x",
      slug: "sebi",
      status: "publish" as const,
    },
    fields: { seo: { title: "t" } },
    dryRun: false,
    existingId: null,
    image: {
      mimeType: "image/png",
      filename: "sebi.png",
      alt: "SEBI",
      mediaId: null,
      replacedMediaId: null,
    },
  },
  imageBase64: Buffer.from("png-bytes").toString("base64"),
  ...over,
});

/** WordPress: media upload → 77, post → 501, alt text and ACF fields saved. */
function wordpress(status = 201) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    calls.push({ url: u, method: init?.method ?? "GET", body: init?.body });
    if (status !== 201) return new Response('{"error":"Not allowed"}', { status });
    if (u.endsWith("/wp/v2/media")) return Response.json({ id: 77 }, { status: 201 });
    if (u.endsWith("/wp/v2/lemonn_news"))
      return Response.json(
        { id: 501, link: "https://wp.lemonn.test/news/sebi", status: "publish" },
        { status: 201 },
      );
    return Response.json({}, { status: 200 });
  });
  return { calls, fetchFn: fetchFn as unknown as typeof fetch };
}

describe("Mac publisher", () => {
  it("uploads the banner, sends the post pointing at it, and reports the post", async () => {
    const wp = wordpress();
    const report = vi.fn(async () => ({ recorded: true, trash: false }));
    const line = await sendJob(settings, job(), wp.fetchFn, report);
    expect(line).toBe('sent "SEBI eases rules" → https://wp.lemonn.test/news/sebi');
    expect(
      wp.calls.map((c) => `${c.method} ${c.url.replace("https://wp.lemonn.test", "")}`),
    ).toEqual([
      "POST /wp-json/wp/v2/media",
      "POST /wp-json/wp/v2/media/77",
      "POST /wp-json/wp/v2/lemonn_news",
      "POST /wp-json/wp/v2/lemonn_news/501",
      "POST /wp-json/acf/v3/lemonn_news/501",
    ]);
    expect(JSON.parse(String(wp.calls[2]!.body))).toMatchObject({ featured_media: 77 });
    expect(report).toHaveBeenCalledWith({
      id: job().id,
      version: 3,
      ok: true,
      existingId: null,
      result: expect.objectContaining({ postId: 501, created: true, fieldsSaved: true }),
      mediaId: 77,
    });
  });

  it("reports a firewall's refusal (off the VPN) as unreachable: the article waits", async () => {
    const report = vi.fn(async () => ({ recorded: true, trash: false }));
    const line = await sendJob(settings, job(), wordpress(403).fetchFn, report);
    expect(line).toMatch(/^can't reach WordPress \(is the VPN on\?\), "SEBI eases rules" waits/);
    expect(report).toHaveBeenCalledWith(
      expect.objectContaining({
        ok: false,
        unreachable: true,
        message: expect.stringMatching(/firewall/),
      }),
    );
  });

  it("reports WordPress's own refusal (it answered) as a failed try", async () => {
    const report = vi.fn(async () => ({ recorded: true, trash: false }));
    const refused = (async () =>
      Response.json({ code: "rest_cannot_create" }, { status: 403 })) as unknown as typeof fetch;
    const line = await sendJob(settings, job({ imageBase64: null }), refused, report);
    expect(line).toMatch(/^failed "SEBI eases rules": This WordPress user isn't allowed/);
    expect(report).toHaveBeenCalledWith(expect.not.objectContaining({ unreachable: true }));
  });

  it("counts a timeout as a try: WordPress may have made the post, so it isn't re-sent endlessly", async () => {
    const report = vi.fn(async () => ({ recorded: true, trash: false }));
    const slow = (async () => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    }) as unknown as typeof fetch;
    const line = await sendJob(settings, job({ imageBase64: null }), slow, report);
    expect(line).toMatch(/^failed "SEBI eases rules": WordPress didn't answer within/);
    expect(report).toHaveBeenCalledWith(expect.not.objectContaining({ unreachable: true }));
  });

  it("removes the post again when the CMS couldn't record it (the article changed)", async () => {
    const wp = wordpress();
    const line = await sendJob(settings, job({ imageBase64: null }), wp.fetchFn, async () => ({
      recorded: false,
      trash: true,
    }));
    expect(line).toMatch(/didn't record it/);
    expect(wp.calls.at(-1)).toMatchObject({
      method: "DELETE",
      url: "https://wp.lemonn.test/wp-json/wp/v2/lemonn_news/501",
    });
  });

  describe("install check", () => {
    const ask = async () => ({ idle: true, wordpressUrl: "https://wp.lemonn.test" });
    it("tries WordPress's REST API with the login even with nothing to send", async () => {
      const seen: string[] = [];
      const ok = (async (url: string | URL | Request) => {
        seen.push(String(url));
        return Response.json({ name: "lemonn-cms" });
      }) as unknown as typeof fetch;
      await expect(check(settings, ok, ask)).resolves.toBeUndefined();
      expect(seen).toEqual(["https://wp.lemonn.test/wp-json/wp/v2/users/me"]);
    });
    it("fails (stopping the install) when a firewall refuses the Mac or the VPN is off", async () => {
      const blocked = (async () =>
        new Response("<html>blocked</html>", { status: 403 })) as unknown as typeof fetch;
      await expect(check(settings, blocked, ask)).rejects.toThrow(/a firewall refused this Mac/);
      const down = (async () => {
        throw new TypeError("fetch failed");
      }) as unknown as typeof fetch;
      await expect(check(settings, down, ask)).rejects.toThrow(
        /can't be reached\. Is the VPN on\?/,
      );
      const wrong = (async () =>
        Response.json({ code: "rest_not_logged_in" }, { status: 401 })) as unknown as typeof fetch;
      await expect(check(settings, wrong, ask)).rejects.toThrow(/refused WORDPRESS_USERNAME/);
    });
  });

  it("reads its settings from the env file and says what is missing", () => {
    expect(() => readSettings("/nonexistent", {})).toThrow(
      /Missing in \/nonexistent: CMS_URL, PUBLISHER_TOKEN, WORDPRESS_USERNAME, WORDPRESS_APP_PASSWORD/,
    );
    expect(
      readSettings("/nonexistent", {
        CMS_URL: "https://cms.test/",
        PUBLISHER_TOKEN: "x",
        WORDPRESS_USERNAME: "u",
        WORDPRESS_APP_PASSWORD: "p",
      }),
    ).toEqual({ cms: "https://cms.test", token: "x", username: "u", appPassword: "p" });
  });

  it("is let in by the CMS only with PUBLISHER_TOKEN", () => {
    const req = (auth?: string) =>
      new Request("https://cms.test/api/publisher/next", {
        method: "POST",
        headers: auth ? { authorization: auth } : {},
      });
    expect(publisherAuthorized(req(`Bearer ${"t".repeat(40)}`), "t".repeat(40))).toBe(true);
    expect(publisherAuthorized(req("Bearer nope"), "t".repeat(40))).toBe(false);
    expect(publisherAuthorized(req(`Bearer ${"t".repeat(40)}`), null)).toBe(false);
  });
});
