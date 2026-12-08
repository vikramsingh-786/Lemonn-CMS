import { describe, expect, it, vi } from "vitest";
import {
  generateImage,
  ImageError,
  imagePrompt,
  scenePrompt,
  sniffImageType,
  withStyle,
} from "@/features/articles/images";
import { pushPost, uploadMedia, withImage } from "@/features/articles/wordpress-api";

vi.mock("server-only", () => ({}));

const config = {
  accountId: "0123456789abcdef0123456789abcdef",
  token: "cf-token",
  model: "@cf/black-forest-labs/flux-1-schnell",
  textModel: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  style: "illustration" as const,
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
  };

  it("asks the text model to describe one picture from the story", async () => {
    const { fn, calls } = fakeFetch({
      status: 200,
      body: { result: { response: '"A bank counter in Pune, a customer opening a deposit."' } },
    });
    const { prompt, fromStory } = await scenePrompt(story, config, fn);
    expect(fromStory).toBe(true);
    expect(prompt).toMatch(/^A bank counter in Pune, a customer opening a deposit\. Minimalist/);
    expect(calls[0]!.url).toContain("/ai/run/@cf/meta/llama-3.3-70b-instruct-fp8-fast");
    const sent = JSON.parse(calls[0]!.init.body as string);
    expect(sent.messages[1].content).toContain("Bank of Maharashtra hikes FD rates");
    expect(sent.messages[1].content).toContain("The bank raised rates.");
    // Pictures without writing: the image model can't spell.
    expect(sent.messages[0].content).toMatch(/Objects only: no people/);
  });

  it("falls back to the headline and summary when the text model fails", async () => {
    const { fn } = fakeFetch({ status: 500, body: {} });
    expect(await scenePrompt(story, config, fn)).toEqual({
      prompt: withStyle(imagePrompt(story)),
      fromStory: false,
    });
  });
});

describe("withStyle", () => {
  it("adds the house style once, so an edited description keeps it without doubling", () => {
    const once = withStyle("A kirana store in Pune.");
    expect(once).toMatch(/^A kirana store in Pune\. Minimalist flat 3D illustration/);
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
      { status: 200, body: {} },
    );
    const { post: withMedia, fields } = withImage(post, {}, 812, "lemonn_news");
    await pushPost(target, withMedia, null, fn, fields);
    expect(JSON.parse(calls[0]!.init.body as string).featured_media).toBe(812);
    expect(JSON.parse(calls[1]!.init.body as string)).toEqual({
      fields: { blog_banner_image: 812 },
    });
  });
});
