import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { widenImage, renderBanner } from "@/features/articles/banner";
import {
  fromLines,
  isBannerLines,
  LIMITS,
  normaliseSpec,
  parseSpecReply,
  toLines,
} from "@/features/articles/banner-spec";
import { bannerSpecFor } from "@/features/articles/images";

vi.mock("server-only", () => ({}));

const config = {
  accountId: "0123456789abcdef0123456789abcdef",
  token: "cf-token",
  model: "@cf/black-forest-labs/flux-1-schnell",
  textModel: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
  style: "template" as const,
  gemini: null,
};
const story = {
  headline: "Physical Settlement in Stock F&O: Rules and Risks",
  summary: "Stock F&O positions open at expiry are settled by delivery.",
  body: "On expiry, stock futures are settled by delivering shares.",
};
const steps = {
  layout: "steps",
  title: "Physical Settlement in Stock F&O",
  steps: [
    { icon: "document", label: "Expiring futures", detail: "Open on expiry day" },
    { icon: "check", label: "Physical settlement", detail: "Delivery, not cash" },
    { icon: "shares", label: "Shares delivered", detail: "Credited or debited" },
  ],
  note: { kind: "risk", text: "Be ready to deliver or take delivery at expiry." },
};

describe("normaliseSpec", () => {
  it("keeps a valid steps banner", () => {
    const spec = normaliseSpec(steps, "", "");
    expect(spec.layout).toBe("steps");
    expect(spec.steps).toHaveLength(3);
    expect(spec.note).toEqual({
      kind: "risk",
      text: "Be ready to deliver or take delivery at expiry.",
    });
  });

  it("cuts long text, replaces unknown icons and falls back to a key point", () => {
    const spec = normaliseSpec(
      { layout: "steps", title: "x".repeat(200), steps: [{ icon: "rocket", label: "Only one" }] },
      "Headline",
      "Summary",
    );
    expect(spec.title).toHaveLength(LIMITS.title);
    expect(spec.title.endsWith("…")).toBe(true);
    expect(spec.layout).toBe("point");
    expect(spec.point).toEqual({ icon: "chart", text: "Summary" });
  });

  it("uses the headline when nothing usable came back", () => {
    expect(normaliseSpec(null, "Headline", "Summary")).toMatchObject({
      layout: "point",
      title: "Headline",
      point: { text: "Summary" },
    });
  });
});

describe("toLines / fromLines", () => {
  it("round-trips, so the editor can change the banner as plain lines", () => {
    const spec = normaliseSpec(steps, "", "");
    const lines = toLines(spec);
    expect(lines).toContain("step: document | Expiring futures | Open on expiry day");
    expect(isBannerLines(lines)).toBe(true);
    expect(fromLines(lines, "", "")).toEqual(spec);
  });

  it("reads a stat banner typed by an editor", () => {
    const spec = fromLines(
      "layout: stat\ntitle: RBI Hikes Repo Rate\nstat: bank | 6.00% | +50 bps | up | Repo rate after MPC",
      "",
      "",
    );
    expect(spec.stat).toEqual({
      icon: "bank",
      value: "6.00%",
      change: "+50 bps",
      direction: "up",
      label: "Repo rate after MPC",
    });
  });
});

describe("parseSpecReply", () => {
  it("finds the JSON in a reply with extra words", () => {
    expect(parseSpecReply('Here you go:\n```json\n{"layout":"point"}\n```')).toEqual({
      layout: "point",
    });
    expect(parseSpecReply("no json")).toBeNull();
  });
});

describe("bannerSpecFor", () => {
  it("asks the text model and normalises its JSON", async () => {
    const fn = vi.fn(
      async () => new Response(JSON.stringify({ result: { response: JSON.stringify(steps) } })),
    ) as unknown as typeof fetch;
    const { spec, fromStory } = await bannerSpecFor(story, config, fn);
    expect(fromStory).toBe(true);
    expect(spec.layout).toBe("steps");
  });

  it("accepts a reply the model already parsed", async () => {
    const fn = vi.fn(
      async () => new Response(JSON.stringify({ result: { response: steps } })),
    ) as unknown as typeof fetch;
    expect((await bannerSpecFor(story, config, fn)).spec.steps).toHaveLength(3);
  });

  it("falls back to the headline when the text model fails", async () => {
    const fn = vi.fn(async () => new Response("{}", { status: 500 })) as unknown as typeof fetch;
    const { spec, fromStory } = await bannerSpecFor(story, config, fn);
    expect(fromStory).toBe(false);
    expect(spec).toMatchObject({ layout: "point", title: story.headline });
  });
});

describe("renderBanner", () => {
  it("draws a 1200×630 PNG", async () => {
    const png = await renderBanner(normaliseSpec(steps, "", ""), "Company announcements");
    expect([...png.slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    const view = new DataView(png.buffer);
    expect([view.getUint32(16), view.getUint32(20)]).toEqual([1200, 630]);
  }, 30_000);
});

describe("widenImage", () => {
  it("puts a square picture, with its caption, on a small 1200×630 JPEG", async () => {
    const square = await renderBanner(normaliseSpec(null, "Square", "Picture"), "");
    const out = await widenImage({ data: square, mimeType: "image/png" }, "Repo rate hiked to 6%");
    expect(out.mimeType).toBe("image/jpeg");
    expect([...out.data.slice(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
    const meta = await sharp(out.data).metadata();
    expect([meta.width, meta.height, meta.format]).toEqual([1200, 630, "jpeg"]);
    expect(out.data.length).toBeLessThan(300_000);
  }, 30_000);
});
