import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { wordpressConfig } = await import("@/lib/env");

describe("wordpressConfig", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("sends from the server by default", () => {
    vi.stubEnv("WORDPRESS_URL", "https://zing.trade/blog");
    vi.stubEnv("WORDPRESS_SEND_FROM", "");
    vi.stubEnv("WORDPRESS_USERNAME", "vikram");
    vi.stubEnv("WORDPRESS_APP_PASSWORD", "abcd efgh ijkl mnop qrst uvwx");
    expect(wordpressConfig()).toMatchObject({ sendFrom: "server", url: "https://zing.trade/blog" });
  });

  it("is off on the server without a login, and browser sending stays available", () => {
    vi.stubEnv("WORDPRESS_URL", "https://zing.trade/blog");
    vi.stubEnv("WORDPRESS_SEND_FROM", "");
    vi.stubEnv("WORDPRESS_USERNAME", "");
    vi.stubEnv("WORDPRESS_APP_PASSWORD", "");
    expect(wordpressConfig()).toBeNull();
    vi.stubEnv("WORDPRESS_SEND_FROM", "browser");
    expect(wordpressConfig()).toMatchObject({ sendFrom: "browser" });
  });
});
