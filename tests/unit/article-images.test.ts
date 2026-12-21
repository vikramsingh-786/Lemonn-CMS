import { afterEach, describe, expect, it, vi } from "vitest";
import {
  generateGeminiImage,
  generateImage,
  ImageError,
  imageLabel,
  imagePrompt,
  labelFiguresInArticle,
  LABEL_MAX,
  scenePrompt,
  sniffImageType,
  withStyle,
} from "@/features/articles/images";
import { deleteMedia, pushPost, uploadMedia, withImage } from "@/features/articles/wordpress-api";

vi.mock("server-only", () => ({}));

const config = {
  accountId: "0123456789abcdef0123456789abcdef",
  token: "cf-token",
  model: "@cf/black-forest-labs/flux-1-schnell",
  textModel: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  style: "editorial" as const,
  gemini: { apiKey: "g-key", model: "gemini-nano-banana-2.1" },
};
const target = {
  url: "https://example.com/wordpress",
  postType: "lemonn_news",
  username: "editor",
  appPassword: "abcd efgh ijkl mnop",
};
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

function fakeFetch(...answers: { status: number; body?: unknown }[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const a = answers.shift()!;
    return new Response(a.body === undefined ? null : JSON.stringify(a.body), { status: a.status });
  });
  return { fn: fn as unknown as typeof fetch, calls };
}

describe("imagePrompt", () => {
  it("is only the headline and summary", () => {
    expect(imagePrompt({ headline: "IREDA raises ₹2,994 crore", summary: "Via a QIP." })).toBe(
      "IREDA raises ₹2,994 crore\n\nVia a QIP.",
    );
  });

  it("fits the model's 2048-character limit", () => {
    expect(imagePrompt({ headline: "H", summary: "x".repeat(5000) })).toHaveLength(2048);
  });
});

describe("scenePrompt", () => {
  const story = {
    headline: "Bank of Maharashtra hikes FD rates",
    summary: "Up to 125 bps.",
    body: "The bank raised rates.",
    category: "Company announcements",
  };
  const brief = {
    category: "Company announcements",
    direction: "positive",
    concept_name: "Rising deposit returns",
    prompt:
      "A modern public-sector bank branch facade at dawn, an empty marble counter with deposit folders, soft blue light.",
    negative_prompt: "No humans, no people",
    label: "Bank of Maharashtra hikes FD rates",
  };

  it("follows the editorial brief and uses its prompt", async () => {
    const { fn, calls } = fakeFetch({
      status: 200,
      body: { result: { response: `Here it is:\n${JSON.stringify(brief)}` } },
    });
    const { prompt, fromStory, concept, label } = await scenePrompt(story, config, fn);
    expect(label).toBe("Bank of Maharashtra hikes FD rates");
    expect(fromStory).toBe(true);
    expect(prompt).toMatch(/^A modern public-sector bank branch facade.*empty of people/);
    expect(concept).toBe("Company announcements · positive · Rising deposit returns");
    expect(calls[0]!.url).toContain("/ai/run/@cf/meta/llama-3.3-70b-instruct-fp8-fast");
    const sent = JSON.parse(calls[0]!.init.body as string);
    expect(sent.messages[0].content).toMatch(/STRICT NO-HUMAN POLICY/);
    expect(sent.messages[0].content).toMatch(/MINIMAL, INDIAN, NATURAL/);
    expect(sent.messages[0].content).toMatch(/TEXT ON THE IMAGE/);
    expect(sent.messages[1].content).toContain("Category in the CMS: Company announcements");
    expect(sent.messages[1].content).toContain("The bank raised rates.");
  });

  it("falls back to the headline and summary when the text model fails", async () => {
    const { fn } = fakeFetch({ status: 500, body: {} });
    expect(await scenePrompt(story, config, fn)).toEqual({
      prompt: withStyle(imagePrompt(story)),
      fromStory: false,
      label: "Bank of Maharashtra hikes FD rates",
    });
  });
});

describe("imageLabel", () => {
  const article = {
    headline: "Adani Ports Buys Karanja Terminal for Rs 682 Cr, Eyes Expansion: Report",
    summary: "The deal is worth ₹682 crore.",
    body: "Adani Ports will pay ₹682 crore.",
  };

  it("uses the story reader's label when its figures are in the article", () => {
    expect(imageLabel("Adani Ports buys Karanja for ₹682 Cr.", article)).toBe(
      "Adani Ports buys Karanja for ₹682 Cr",
    );
  });

  it("refuses a label with an invented figure, or one too long, and uses the headline", () => {
    const fallback = "Adani Ports Buys Karanja Terminal for Rs 682 Cr, Eyes…";
    expect(imageLabel("Adani Ports buys Karanja for ₹900 Cr", article)).toBe(fallback);
    expect(imageLabel("x".repeat(80), article)).toBe(fallback);
    expect(imageLabel(null, article)).toBe(fallback);
  });

  it("checks whole figures with their units, not stray digits", () => {
    const rbi = {
      headline: "RBI MPC Decides to Hike Repo Rate by 50 Bps to 6%: Report",
      summary: "The repo rate rises to 6 per cent; 6 members voted for the hike.",
      body: "The MPC raised the repo rate by 50 basis points. Glenmark faces more than 35 suits.",
    };
    const text = `${rbi.headline} ${rbi.summary} ${rbi.body}`;
    // In the article with the same unit.
    expect(labelFiguresInArticle("Repo rate hiked to 6%", text)).toBe(true);
    expect(labelFiguresInArticle("Repo rate up 50 bps", text)).toBe(true);
    expect(labelFiguresInArticle("Glenmark faces 35+ suits", text)).toBe(true);
    // A digit that only appears inside other figures, or with another unit, is not enough.
    expect(labelFiguresInArticle("Repo rate hiked to 5%", text)).toBe(false);
    expect(labelFiguresInArticle("Repo rate up 0.5%", text)).toBe(false);
    expect(labelFiguresInArticle("Repo rate up 50%", text)).toBe(false);
    expect(labelFiguresInArticle("Repo rate up 6 bps", text)).toBe(false);
    expect(labelFiguresInArticle("RBI raises rate to 60%", text)).toBe(false);
    // Amounts: the same figure in another style (Rs/crore vs ₹/Cr) passes, another number doesn't.
    const adani = "Adani Ports buys Karanja Terminal for Rs 682 crore.";
    expect(labelFiguresInArticle("Adani Ports buys Karanja for ₹682 Cr", adani)).toBe(true);
    expect(labelFiguresInArticle("Adani Ports buys Karanja for ₹68 Cr", adani)).toBe(false);
    expect(labelFiguresInArticle("Adani Ports buys Karanja for ₹682 lakh", adani)).toBe(false);
    // Names with digits are not figures.
    expect(labelFiguresInArticle("Q2 FY27 profit up", "Profit rose.")).toBe(true);
  });

  it("cuts a long headline at a word", () => {
    const label = imageLabel(null, { ...article, headline: "word ".repeat(30).trim() });
    expect(label.length).toBeLessThanOrEqual(LABEL_MAX);
    expect(label.endsWith("word…")).toBe(true);
  });
});

describe("withStyle", () => {
  it("adds the house rules once, so an edited description keeps them without doubling", () => {
    const once = withStyle("A bank facade.");
    expect(once).toMatch(
      /^A bank facade\. Premium, minimal but striking editorial photograph taken in India/,
    );
    expect(withStyle("A street.", "photo")).toMatch(/Editorial news photograph/);
    expect(withStyle(once)).toBe(once);
  });
});

describe("sniffImageType", () => {
  it("recognises JPEG, PNG and WebP, and nothing else", () => {
    expect(sniffImageType(JPEG)).toBe("image/jpeg");
    expect(sniffImageType(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]))).toBe("image/png");
    expect(sniffImageType(new TextEncoder().encode("RIFF1234WEBPVP8 "))).toBe("image/webp");
    expect(sniffImageType(new TextEncoder().encode("<html>"))).toBeNull();
  });
});

describe("generateImage", () => {
  it("asks Cloudflare Workers AI and decodes the image", async () => {
    const { fn, calls } = fakeFetch({
      status: 200,
      body: { success: true, result: { image: Buffer.from(JPEG).toString("base64") } },
    });
    const image = await generateImage("a prompt", config, fn);
    expect(image.mimeType).toBe("image/jpeg");
    expect([...image.data]).toEqual([...JPEG]);
    expect(calls[0]!.url).toBe(
      `https://api.cloudflare.com/client/v4/accounts/${config.accountId}/ai/run/${config.model}`,
    );
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe(
      "Bearer cf-token",
    );
    // Exactly these: the model refuses any other property (e.g. seed).
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      prompt: "a prompt",
      steps: 8,
    });
  });

  it("explains a used-up free allowance", async () => {
    const { fn } = fakeFetch({ status: 429, body: {} });
    await expect(generateImage("p", config, fn)).rejects.toThrow(/allowance/i);
  });

  it("explains a wrong account id, and passes on Cloudflare's reason otherwise", async () => {
    const wrong = fakeFetch({
      status: 400,
      body: {
        errors: [{ code: 7003, message: "Could not route to /client/v4/accounts/x/ai/run" }],
      },
    });
    await expect(generateImage("p", config, wrong.fn)).rejects.toThrow(/Account ID/);
    const other = fakeFetch({
      status: 400,
      body: { errors: [{ code: 5006, message: "bad input" }] },
    });
    await expect(generateImage("p", config, other.fn)).rejects.toThrow(
      "Cloudflare answered 400: 5006: bad input.",
    );
  });

  it("refuses an answer without an image", async () => {
    const { fn } = fakeFetch({ status: 200, body: { result: {} } });
    await expect(generateImage("p", config, fn)).rejects.toBeInstanceOf(ImageError);
  });
});

describe("generateGeminiImage", () => {
  const gemini = config.gemini;

  it("asks the Gemini image model for one wide image and decodes it", async () => {
    const { fn, calls } = fakeFetch({
      status: 200,
      body: {
        candidates: [
          {
            content: {
              parts: [
                { text: "Here you go" },
                {
                  inlineData: { mimeType: "image/png", data: Buffer.from(JPEG).toString("base64") },
                },
              ],
            },
          },
        ],
      },
    });
    const image = await generateGeminiImage("a prompt", gemini, fn);
    // The bytes decide the type, not what the answer says.
    expect(image.mimeType).toBe("image/jpeg");
    expect([...image.data]).toEqual([...JPEG]);
    expect(calls[0]!.url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-nano-banana-2.1:generateContent",
    );
    expect((calls[0]!.init.headers as Record<string, string>)["x-goog-api-key"]).toBe("g-key");
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      contents: [{ role: "user", parts: [{ text: "a prompt" }] }],
      generationConfig: {
        responseModalities: ["IMAGE"],
        imageConfig: { aspectRatio: "16:9", imageSize: "1K" },
      },
    });
  });

  it("explains used-up credits, a wrong key and an unknown model", async () => {
    await expect(
      generateGeminiImage("p", gemini, fakeFetch({ status: 402, body: {} }).fn),
    ).rejects.toThrow(/credits are used up/);
    await expect(
      generateGeminiImage("p", gemini, fakeFetch({ status: 403, body: {} }).fn),
    ).rejects.toThrow(/GEMINI_API_KEY/);
    await expect(
      generateGeminiImage("p", gemini, fakeFetch({ status: 404, body: {} }).fn),
    ).rejects.toThrow(/GEMINI_IMAGE_MODEL/);
  });

  it("says why when the answer has no image (safety filter)", async () => {
    const { fn } = fakeFetch({
      status: 200,
      body: { candidates: [{ finishReason: "IMAGE_SAFETY", content: { parts: [] } }] },
    });
    await expect(generateGeminiImage("p", gemini, fn)).rejects.toBeInstanceOf(ImageError);
    await expect(
      generateGeminiImage(
        "p",
        gemini,
        fakeFetch({ status: 200, body: { candidates: [{ finishReason: "IMAGE_SAFETY" }] } }).fn,
      ),
    ).rejects.toThrow(/IMAGE_SAFETY/);
  });
});

describe("uploadMedia", () => {
  it("uploads the bytes to the media library, sets the alt text and returns the id", async () => {
    const { fn, calls } = fakeFetch({ status: 201, body: { id: 812 } }, { status: 200, body: {} });
    const data = new Uint8Array(new ArrayBuffer(JPEG.length));
    data.set(JPEG);
    const id = await uploadMedia(
      target,
      { data, mimeType: "image/jpeg", filename: "ireda-qip.jpg", alt: "IREDA QIP" },
      fn,
    );
    expect(id).toBe(812);
    expect(calls[0]!.url).toBe("https://example.com/wordpress/wp-json/wp/v2/media");
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers["Content-Type"]).toBe("image/jpeg");
    expect(headers["Content-Disposition"]).toBe('attachment; filename="ireda-qip.jpg"');
    expect(calls[0]!.init.body).toBe(data);
    expect(calls[1]!.url).toBe("https://example.com/wordpress/wp-json/wp/v2/media/812");
    expect(JSON.parse(calls[1]!.init.body as string)).toEqual({ alt_text: "IREDA QIP" });
  });

  it("fails clearly when WordPress refuses the upload", async () => {
    const { fn } = fakeFetch({ status: 403, body: { code: "rest_cannot_create" } });
    await expect(
      uploadMedia(
        target,
        { data: new Blob([]), mimeType: "image/jpeg", filename: "a.jpg", alt: "" },
        fn,
      ),
    ).rejects.toThrow(/Uploading the image failed/);
  });
});

describe("withImage", () => {
  const post = { title: "T", content: "C", excerpt: "E", slug: "t", status: "draft" as const };
  it("sets the featured image and, on custom post types, the banner field", () => {
    expect(withImage(post, { seo: { title: "S" } }, 812, "lemonn_news")).toEqual({
      post: { ...post, featured_media: 812 },
      fields: { seo: { title: "S" }, blog_banner_image: 812 },
    });
    expect(withImage(post, {}, 812, "posts").fields).toEqual({});
    expect(withImage(post, {}, null, "lemonn_news")).toEqual({ post, fields: {} });
  });

  it("sends featured_media with the post", async () => {
    const { fn, calls } = fakeFetch(
      { status: 201, body: { id: 5, link: "https://example.com/wordpress/?p=5", status: "draft" } },
      { status: 200, body: { acf: { blog_banner_image: 812 } } },
    );
    const { post: withMedia, fields } = withImage(post, {}, 812, "lemonn_news");
    await pushPost(target, withMedia, null, fn, fields);
    expect(JSON.parse(calls[0]!.init.body as string).featured_media).toBe(812);
    expect(JSON.parse(calls[1]!.init.body as string)).toEqual({
      acf: { blog_banner_image: 812 },
    });
  });
});

describe("deleteMedia", () => {
  it("deletes the replaced media item for good (media has no trash)", async () => {
    const { fn, calls } = fakeFetch({ status: 200, body: { deleted: true } });
    expect(await deleteMedia(target, 812, fn)).toBe(true);
    expect(calls[0]!.url).toBe("https://example.com/wordpress/wp-json/wp/v2/media/812?force=true");
    expect(calls[0]!.init.method).toBe("DELETE");
  });

  it("counts an already-deleted item as done, and never throws", async () => {
    expect(await deleteMedia(target, 812, fakeFetch({ status: 404, body: {} }).fn)).toBe(true);
    expect(await deleteMedia(target, 812, fakeFetch({ status: 403, body: {} }).fn)).toBe(false);
    const down = vi.fn(async () => {
      throw new TypeError("network");
    }) as unknown as typeof fetch;
    expect(await deleteMedia(target, 812, down)).toBe(false);
  });
});

describe("BANNER_STYLE", () => {
  afterEach(() => vi.unstubAllEnvs());
  const base = () => {
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "0123456789abcdef0123456789abcdef");
    vi.stubEnv("CLOUDFLARE_AI_TOKEN", "t");
  };

  it("is editorial by default, and the old name illustration still means editorial", async () => {
    const { imageConfig } = await import("@/lib/env");
    base();
    expect(imageConfig()?.style).toBe("editorial");
    vi.stubEnv("BANNER_STYLE", "illustration");
    expect(imageConfig()?.style).toBe("editorial");
    vi.stubEnv("BANNER_STYLE", "template");
    expect(imageConfig()?.style).toBe("template");
    vi.stubEnv("BANNER_STYLE", "cartoon");
    expect(() => imageConfig()).toThrow(/BANNER_STYLE/);
  });

  it("makes pictures with Gemini when GEMINI_API_KEY is set", async () => {
    const { imageConfig } = await import("@/lib/env");
    base();
    vi.stubEnv("GEMINI_API_KEY", "");
    expect(imageConfig()?.gemini).toBeNull();
    vi.stubEnv("GEMINI_API_KEY", "k");
    expect(imageConfig()?.gemini).toEqual({ apiKey: "k", model: "gemini-nano-banana-2.1" });
    vi.stubEnv("GEMINI_IMAGE_MODEL", "gemini-3.1-flash-lite-image");
    expect(imageConfig()?.gemini?.model).toBe("gemini-3.1-flash-lite-image");
  });
});
