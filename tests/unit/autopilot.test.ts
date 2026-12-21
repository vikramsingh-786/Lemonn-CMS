// The autopilot: drafts are fixed, approved, given a banner and published by themselves, one
// every 5 minutes; what it can't approve waits for an editor.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Article, ArticleEvent } from "@/features/articles/types";
import type { DraftCheck } from "@/features/research/types";
import { formattedBody } from "./fixtures";

const BODY = formattedBody("SEBI approved the issue on Tuesday.");

// ---------- an in-memory newsroom ----------
type Ev = ArticleEvent;
let articles: Map<string, Article>;
let sentAt: number[];
let clock: number;
let enabled: boolean;
let wpServer: boolean;
let mode: "all" | "telegram";
let told: string[];
let testRun: boolean;
let publisher: boolean;
let ticks: Map<string, number>;
const AUTOPILOT = "Autopilot";

const check = (name: DraftCheck["check"], passed: boolean): DraftCheck =>
  ({ check: name, passed, note: passed ? "" : `${name} failed` }) as DraftCheck;

function makeArticle(candidateId: string, over: Partial<Article> = {}): Article {
  return {
    id: `a-${candidateId}`,
    runId: "run1",
    candidateId,
    status: "draft",
    headline: `Story ${candidateId}`,
    summary: "s",
    body: BODY,
    seoTitle: "t",
    seoDescription: "d",
    category: "IPO",
    tags: [],
    checks: [check("figures", true)],
    version: 1,
    createdAt: "",
    updatedAt: "",
    updatedByName: null,
    history: [],
    wordpress: null,
    image: null,
    ...over,
  };
}

const event = (a: Article, kind: string, note: string, userName = AUTOPILOT) =>
  a.history.push({ kind, note, version: a.version, at: "", userName } as unknown as Ev);

vi.mock("@/features/articles/autopilot-settings", () => ({
  AUTOPILOT_EMAIL: "autopilot@x",
  ensureTelegramDefault: vi.fn(async (setting: unknown) => setting),
  getAutopilot: vi.fn(async () => ({
    enabled,
    mode,
    updatedAt: enabled ? "2026-12-17T00:00:00.000Z" : null,
    updatedBy: null,
  })),
}));
vi.mock("@/lib/env", () => ({
  telegramConfig: () => null,
  publisherToken: () => (publisher ? "t".repeat(40) : null),
  websiteNewsUrl: () => "https://lemonn.co.in/news",
  wordpressConfig: () => ({
    url: "https://zing.trade/blog",
    sendFrom: wpServer ? "server" : "browser",
    credentials: wpServer ? { username: "u", password: "p" } : null,
    dryRun: false,
  }),
}));
vi.mock("@/lib/password", () => ({ hashPassword: async () => "hash" }));
vi.mock("@/features/research/run-store", () => ({
  getRun: vi.fn(async () => ({
    drafts: [...articles.values()].map((a) => ({ candidateId: a.candidateId })),
    ...(testRun && { test: true }),
  })),
}));
vi.mock("@/lib/db", () => ({
  db: () => ({
    $queryRaw: async () => [{ id: "lock" }],
    workerTick: {
      update: async () => ({}),
      findUnique: async ({ where }: { where: { id: string } }) =>
        ticks.has(where.id) ? { at: new Date(ticks.get(where.id)!) } : null,
      upsert: async ({ where, update }: { where: { id: string }; update: { at: Date } }) =>
        void ticks.set(where.id, update.at.getTime()),
    },
    user: { findUnique: async () => ({ id: "autopilot-user" }) },
    researchRun: { findMany: async () => [{ id: "run1" }] },
    articleEvent: {
      findFirst: async () => (sentAt.length > 0 ? { at: new Date(sentAt.at(-1)!) } : null),
      create: async ({ data }: { data: { articleId: string; kind: string; note: string } }) => {
        const a = [...articles.values()].find((x) => x.id === data.articleId)!;
        event(a, data.kind, data.note);
      },
    },
  }),
}));
vi.mock("@/features/articles/fix", () => ({ fixArticle: vi.fn() }));
vi.mock("@/features/articles/telegram", () => ({
  isChosen: (a: Article) =>
    a.history.some((e) => e.note.startsWith("Autopilot: chosen on Telegram")),
  notifyDrafts: vi.fn(async () => true),
  tellChats: vi.fn(async (text: string) => void told.push(text)),
}));
vi.mock("@/features/articles/store", () => ({
  articleForDraft: vi.fn(async (_run: string, candidateId: string) =>
    structuredClone(articles.get(candidateId) ?? null),
  ),
  saveArticle: vi.fn(async (id: string, input: { status: string; body: string }) => {
    const a = [...articles.values()].find((x) => x.id === id)!;
    if (a.checks.some((c) => c.check === "no_advice" && !c.passed))
      return { ok: false, status: 422, message: "Fix the failing checks first: no advice." };
    a.status = input.status as Article["status"];
    a.body = input.body;
    a.version++;
    event(a, "ready", "");
    return { ok: true, article: structuredClone(a) };
  }),
  generateArticleImage: vi.fn(async (id: string) => {
    const a = [...articles.values()].find((x) => x.id === id)!;
    a.image = {
      mimeType: "image/png",
      createdAt: "",
      wpMediaId: null,
      replacedWpMediaId: null,
      prompt: "",
    };
    return { ok: true, article: a };
  }),
  getArticle: vi.fn(async (id: string) =>
    structuredClone([...articles.values()].find((x) => x.id === id) ?? null),
  ),
  recordWordPressSend: vi.fn(async (id: string) => {
    const a = [...articles.values()].find((x) => x.id === id)!;
    a.wordpress = { postId: 9, link: "https://lemonn.co.in/news/x" } as Article["wordpress"];
    sentAt.push(clock);
    return { ok: true, article: a };
  }),
  sendToWordPress: vi.fn(async (id: string) => {
    const a = [...articles.values()].find((x) => x.id === id)!;
    a.wordpress = {
      postId: 1,
      link: `https://lemonn.co.in/news/${a.candidateId}`,
    } as Article["wordpress"];
    sentAt.push(clock);
    return { ok: true, article: a };
  }),
}));

const { autopilotStep, SEND_GAP_MS, nextForPublisher, publisherResult, publisherSeen } =
  await import("@/features/articles/autopilot");
const store = await import("@/features/articles/store");
const { fixArticle } = await import("@/features/articles/fix");

const now = () => clock;
/** One background tick with plenty of time. */
const tick = () => autopilotStep(clock + 280_000, now);

beforeEach(() => {
  vi.clearAllMocks();
  articles = new Map();
  sentAt = [];
  clock = Date.parse("2026-12-17T03:00:00Z");
  enabled = true;
  wpServer = true;
  mode = "all";
  told = [];
  testRun = false;
  publisher = false;
  ticks = new Map();
  vi.mocked(fixArticle).mockImplementation(async (id) => {
    const a = [...articles.values()].find((x) => x.id === id)!;
    return {
      ok: true,
      fields: { ...a, body: `${BODY}\n\nFixed.` },
      checks: [],
      fixed: [],
      remaining: [],
    } as never;
  });
});

describe("autopilot", () => {
  it("does nothing while switched off", async () => {
    enabled = false;
    articles.set("c1", makeArticle("c1"));
    expect(await tick()).toEqual({ status: "off", actions: [] });
    expect(store.saveArticle).not.toHaveBeenCalled();
  });

  it("fixes, approves, makes the banner and publishes the first draft at once", async () => {
    articles.set("c1", makeArticle("c1", { checks: [check("no_hype", false)] }));
    const report = await tick();
    expect(report.actions).toEqual(["approved (Story c1)", "image (Story c1)", "sent (Story c1)"]);
    const a = articles.get("c1")!;
    expect(fixArticle).toHaveBeenCalledTimes(1);
    expect(a.body).toMatch(/Fixed\.$/);
    expect(a.status).toBe("ready");
    expect(vi.mocked(store.saveArticle).mock.calls[0]![1]).toMatchObject({
      status: "ready",
      confirmPartial: true,
      confirmWarnings: true,
      allowChecks: ["figures", "no_copying", "no_hype"],
    });
  });

  it("publishes one draft every 5 minutes", async () => {
    for (const id of ["c1", "c2", "c3"]) articles.set(id, makeArticle(id));
    await tick();
    expect(sentAt).toHaveLength(1);
    expect([...articles.values()].map((a) => a.status)).toEqual(["ready", "ready", "ready"]);
    clock += 2 * 60_000; // a tick 2 minutes later sends nothing
    await tick();
    expect(sentAt).toHaveLength(1);
    clock += 3 * 60_000;
    await tick();
    clock += SEND_GAP_MS;
    await tick();
    expect(sentAt).toHaveLength(3);
    expect(sentAt[1]! - sentAt[0]!).toBe(SEND_GAP_MS);
    expect(sentAt[2]! - sentAt[1]!).toBe(SEND_GAP_MS);
  });

  it("holds a draft with investment advice it can't approve for an editor", async () => {
    articles.set("c1", makeArticle("c1", { checks: [check("no_advice", false)] }));
    await tick();
    const a = articles.get("c1")!;
    expect(a.status).toBe("draft");
    expect(a.history.at(-1)!.note).toMatch(/^Autopilot: held for an editor: .*no advice/);
    vi.mocked(fixArticle).mockClear();
    await tick(); // held: not tried again
    expect(fixArticle).not.toHaveBeenCalled();
  });

  it("tries Fix with AI again on the next tick, then approves what there is", async () => {
    const slow = { ok: false as const, status: 502 as const, message: "Gemini took too long." };
    vi.mocked(fixArticle).mockResolvedValueOnce(slow).mockResolvedValueOnce(slow);
    articles.set("c1", makeArticle("c1", { checks: [check("figures", false)] }));
    expect((await tick()).actions).toEqual(["fix failed (Story c1)"]);
    expect(articles.get("c1")!.status).toBe("draft");
    expect((await tick()).actions[0]).toBe("approved (Story c1)");
    const notes = articles.get("c1")!.history.map((e) => e.note);
    expect(notes).toContain("Autopilot: Fix with AI failed again: Gemini took too long.");
    expect(notes).toContain("Autopilot: approved; checks still failing, allowed: figures.");
  });

  it("holds an article WordPress keeps refusing after 3 tries", async () => {
    const refused = {
      ok: false as const,
      status: 502 as const,
      message: "WordPress refused (401).",
    };
    vi.mocked(store.sendToWordPress)
      .mockResolvedValueOnce(refused)
      .mockResolvedValueOnce(refused)
      .mockResolvedValueOnce(refused);
    articles.set("c1", makeArticle("c1", { status: "ready", image: {} as Article["image"] }));
    for (let i = 0; i < 4; i++) {
      await tick();
      clock += SEND_GAP_MS;
    }
    expect(store.sendToWordPress).toHaveBeenCalledTimes(3);
    expect(articles.get("c1")!.history.at(-1)!.note).toMatch(
      /^Autopilot: held for an editor: Send to WordPress failed/,
    );
  });

  it("leaves a draft an editor is editing alone", async () => {
    const a = makeArticle("c1");
    event(a, "saved", "", "Vikram");
    articles.set("c1", a);
    expect((await tick()).actions).toEqual([]);
  });

  it("sends an article an editor approved", async () => {
    const a = makeArticle("c1", { status: "ready" });
    event(a, "ready", "", "Vikram");
    articles.set("c1", a);
    expect((await tick()).actions).toEqual(["image (Story c1)", "sent (Story c1)"]);
  });

  it("tries the banner twice, then publishes without one", async () => {
    const busy = { ok: false as const, status: 502 as const, message: "Gemini is busy." };
    vi.mocked(store.generateArticleImage).mockResolvedValueOnce(busy).mockResolvedValueOnce(busy);
    articles.set("c1", makeArticle("c1", { status: "ready" }));
    expect((await tick()).actions).toEqual(["image failed (Story c1)"]);
    clock += SEND_GAP_MS;
    const second = await tick();
    expect(second.actions).toEqual(["image failed (Story c1)", "sent (Story c1)"]);
    expect(articles.get("c1")!.history.at(-1)!.note).toMatch(/published without one/);
  });

  it("only fixes and approves when WordPress can't be sent to from the server", async () => {
    wpServer = false;
    articles.set("c1", makeArticle("c1"));
    expect((await tick()).actions).toEqual(["approved (Story c1)", "image (Story c1)"]);
    expect(store.sendToWordPress).not.toHaveBeenCalled();
  });

  it("in Telegram mode publishes only the chosen drafts, and tells the chats", async () => {
    mode = "telegram";
    for (const id of ["c1", "c2"]) articles.set(id, makeArticle(id));
    await tick();
    const telegram = await import("@/features/articles/telegram");
    expect(telegram.notifyDrafts).toHaveBeenCalledWith("2026-12-17T00:00:00.000Z");
    expect(store.saveArticle).not.toHaveBeenCalled(); // nothing chosen yet
    event(articles.get("c2")!, "autopilot", "Autopilot: chosen on Telegram by Vikram.");
    expect((await tick()).actions).toEqual([
      "approved (Story c2)",
      "image (Story c2)",
      "sent (Story c2)",
    ]);
    expect(articles.get("c1")!.status).toBe("draft");
    expect(told).toEqual(["Published: Story c2\nhttps://lemonn.co.in/news/story-c2"]);
  });

  it("tells the chats when it holds an article", async () => {
    articles.set("c1", makeArticle("c1", { checks: [check("no_advice", false)] }));
    await tick();
    expect(told[0]).toMatch(/^Held for an editor: Story c1\n.*no advice/);
  });

  it("on a test run calls no AI, makes no banner and sends a WordPress draft", async () => {
    testRun = true;
    articles.set("c1", makeArticle("c1", { checks: [check("traceable", false)] }));
    expect((await tick()).actions).toEqual(["approved (Story c1)", "sent (Story c1)"]);
    expect(fixArticle).not.toHaveBeenCalled();
    expect(store.generateArticleImage).not.toHaveBeenCalled();
    expect(vi.mocked(store.sendToWordPress).mock.calls[0]![3]).toEqual({ asDraft: true });
    // A draft has no page on the website: the chats get the post in wp-admin.
    expect(told[0]).toBe(
      "Published (test, saved as a WordPress draft): Story c1\nhttps://zing.trade/blog/wp-admin/post.php?post=1&action=edit",
    );
  });

  describe("with the Mac publisher (WordPress only reachable on the company VPN)", () => {
    beforeEach(() => {
      wpServer = false;
      publisher = true;
    });

    it("prepares articles on the server and leaves the sending to the publisher, 5 minutes apart", async () => {
      for (const id of ["c1", "c2"]) articles.set(id, makeArticle(id));
      await publisherSeen(clock); // the Mac is on
      expect((await tick()).actions).toEqual([
        "approved (Story c1)",
        "image (Story c1)",
        "approved (Story c2)",
        "image (Story c2)",
      ]);
      expect(store.sendToWordPress).not.toHaveBeenCalled();
      const job = await nextForPublisher(now);
      expect(job).toMatchObject({ article: { candidateId: "c1" }, test: false });
      const ok = await publisherResult({
        id: "a-c1",
        version: 2,
        ok: true,
        existingId: null,
        result: {
          postId: 9,
          link: "https://lemonn.co.in/news/x",
          status: "publish",
          created: true,
        },
      });
      expect(ok).toEqual({ recorded: true, trash: false });
      expect(told).toEqual(["Published: Story c1\nhttps://lemonn.co.in/news/story-c1"]);
      expect(await nextForPublisher(now)).toEqual({ waitMs: SEND_GAP_MS - 30_000 });
      clock += SEND_GAP_MS;
      expect(await nextForPublisher(now)).toMatchObject({ article: { candidateId: "c2" } });
    });

    it("holds an article WordPress refused three times", async () => {
      articles.set("c1", makeArticle("c1", { status: "ready", image: {} as Article["image"] }));
      for (let i = 0; i < 3; i++)
        await publisherResult({ id: "a-c1", version: 1, ok: false, message: "Blocked (403)." });
      expect(articles.get("c1")!.history.at(-1)!.note).toBe(
        "Autopilot: held for an editor: Send to WordPress failed: Blocked (403).",
      );
      expect(await nextForPublisher(now)).toBeNull();
    });

    it("lets an article wait, without counting tries, while the Mac can't reach WordPress", async () => {
      articles.set("c1", makeArticle("c1", { status: "ready", image: {} as Article["image"] }));
      await publisherSeen(clock);
      for (let i = 0; i < 5; i++)
        await publisherResult(
          { id: "a-c1", version: 1, ok: false, message: "A firewall…", unreachable: true },
          now,
        );
      expect(articles.get("c1")!.history).toEqual([]); // no tries, not held
      expect(await nextForPublisher(now)).toMatchObject({ article: { candidateId: "c1" } });
      await tick();
      expect(told).toEqual([
        expect.stringMatching(/the Mac can't reach WordPress\. Connect it to the company VPN/),
      ]);
      // Back on the VPN: the send goes through and the warning stops.
      await publisherResult({
        id: "a-c1",
        version: 1,
        ok: true,
        existingId: null,
        result: {
          postId: 9,
          link: "https://lemonn.co.in/news/x",
          status: "publish",
          created: true,
        },
      });
      expect(told.at(-1)).toBe("Published: Story c1\nhttps://lemonn.co.in/news/story-c1");
    });

    it("tells the chats, once an hour, when articles wait and the Mac is away", async () => {
      articles.set("c1", makeArticle("c1", { status: "ready", image: {} as Article["image"] }));
      await publisherSeen(clock - 20 * 60_000); // last heard 20 minutes ago
      await tick();
      expect(told).toEqual([expect.stringMatching(/^Waiting for the publisher Mac: "Story c1"/)]);
      clock += 10 * 60_000;
      await tick();
      expect(told).toHaveLength(1); // not again within the hour
      await publisherSeen(clock);
      clock += 61 * 60_000;
      await publisherSeen(clock - 60_000); // on again
      await tick();
      expect(told).toHaveLength(1);
    });
  });

  it("starts no step it can't finish before the tick ends", async () => {
    articles.set("c1", makeArticle("c1"));
    expect((await autopilotStep(clock + 60_000, now)).actions).toEqual([]);
  });
});
