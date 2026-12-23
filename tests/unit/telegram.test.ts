// Choosing drafts on Telegram: the numbered list, replies like "1 2 5" (and "4" later), and who
// may choose.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Article } from "@/features/articles/types";

let ticks = new Map<string, number>();
let list: { runId: string; candidateIds: string[]; headlines: string[]; sentAt: string } | null;
let archive = new Map<string, NonNullable<typeof list>>();
let articles: Map<string, Article>;
let sent: { chatId: string; text: string; buttons?: { text: string; callback_data: string }[][] }[];
let edits: { messageId: number; text: string; buttons: unknown[] }[];
let answers: string[];
let chatIds: string[];
let latestRun: { id: string; createdAt: Date } | null;

vi.mock("@/lib/env", () => ({
  telegramConfig: () => ({ token: "1:x", chatIds, secret: "s".repeat(20) }),
}));
vi.mock("@/lib/telegram", () => ({
  sendTelegram: vi.fn(async (_c: unknown, chatId: string, text: string) => {
    sent.push({ chatId, text });
  }),
  broadcastTelegram: vi.fn(
    async (_c: unknown, text: string, buttons?: { text: string; callback_data: string }[][]) => {
      for (const chatId of chatIds) sent.push({ chatId, text, buttons });
      return chatIds.length;
    },
  ),
  editTelegram: vi.fn(
    async (
      _c: unknown,
      _chat: string,
      messageId: number,
      text: string,
      buttons: unknown[] = [],
    ) => {
      edits.push({ messageId, text, buttons });
    },
  ),
  getTelegramWebhook: vi.fn(async () => ""),
  setTelegramWebhook: vi.fn(async () => {}),
  answerTelegramButton: vi.fn(async (_c: unknown, _id: string, text: string) => {
    answers.push(text);
  }),
}));
vi.mock("@/features/articles/autopilot-settings", () => ({
  getTelegramList: vi.fn(async () => list),
  setTelegramList: vi.fn(async (l: NonNullable<typeof list>) => {
    list = l;
    archive.set(l.runId.slice(0, 8), l);
  }),
  telegramListKey: (l: { runId: string }) => l.runId.slice(0, 8),
  findTelegramList: vi.fn(async (key: string) =>
    list && list.runId.slice(0, 8) === key ? list : (archive.get(key) ?? null),
  ),
}));
vi.mock("@/features/research/run-store", () => ({
  getRun: vi.fn(async () => ({
    drafts: [
      { candidateId: "c1", headline: "RBI holds the repo rate" },
      { candidateId: "c2", headline: "SEBI warns PNB's former CFO" },
      { candidateId: "c3", headline: "Camlin plans a rights issue" },
    ],
  })),
}));
vi.mock("@/features/articles/store", () => ({
  getArticle: vi.fn(async (id: string) => [...articles.values()].find((a) => a.id === id) ?? null),
  articleForDraft: vi.fn(async (_run: string, id: string) => {
    if (!articles.has(id))
      articles.set(id, {
        id: `a-${id}`,
        candidateId: id,
        status: "draft",
        version: 1,
        history: [],
        wordpress: null,
      } as unknown as Article);
    return articles.get(id)!;
  }),
}));
vi.mock("@/lib/db", () => ({
  db: () => ({
    researchRun: { findFirst: async () => latestRun },
    workerTick: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        ticks.has(where.id) ? { at: new Date(ticks.get(where.id)!) } : null,
      upsert: async ({ where, update }: { where: { id: string }; update: { at: Date } }) =>
        void ticks.set(where.id, update.at.getTime()),
    },
    articleEvent: {
      create: async ({ data }: { data: { articleId: string; note: string } }) => {
        const a = [...articles.values()].find((x) => x.id === data.articleId)!;
        a.history.push({ kind: "autopilot", note: data.note } as Article["history"][number]);
      },
    },
  }),
}));

const {
  parseChoice,
  notifyDrafts,
  handleTelegramUpdate,
  isChosen,
  verifyTelegramSecret,
  ensureTelegramWebhook,
} = await import("@/features/articles/telegram");
const tg = await import("@/lib/telegram");

const ME = "111";
const say = (text: string, chatId = ME) =>
  handleTelegramUpdate(
    { message: { text, chat: { id: Number(chatId) }, from: { first_name: "Vikram" } } },
    async () => "autopilot-user",
  );
const lastReply = () => sent.at(-1)!.text;

beforeEach(() => {
  ticks = new Map();
  list = null;
  archive = new Map();
  articles = new Map();
  sent = [];
  edits = [];
  answers = [];
  chatIds = [ME];
  latestRun = { id: "run1", createdAt: new Date("2026-12-17T13:00:00Z") };
});

describe("reading a reply", () => {
  it("takes numbers in any form, all and none", () => {
    expect(parseChoice("1 2 5")).toEqual([1, 2, 5]);
    expect(parseChoice("1,2 aur 5")).toEqual([1, 2, 5]);
    expect(parseChoice("4")).toEqual([4]);
    expect(parseChoice("All")).toEqual({ all: true });
    expect(parseChoice("sab publish karo")).toEqual({ all: true });
    expect(parseChoice("kuch nahi")).toEqual({ none: true });
    expect(parseChoice("hello")).toBeNull();
  });

  it("accepts only Telegram's secret", () => {
    const config = { token: "1:x", chatIds: [], secret: "s".repeat(20) };
    expect(verifyTelegramSecret("s".repeat(20), config)).toBe(true);
    expect(verifyTelegramSecret("t".repeat(20), config)).toBe(false);
    expect(verifyTelegramSecret(null, config)).toBe(false);
  });
});

describe("the draft list", () => {
  it("is sent once per finished run: a heading, then each draft with its buttons", async () => {
    expect(await notifyDrafts("2026-12-17T00:00:00Z")).toBe(true);
    expect(sent.map((m) => m.text)).toEqual([
      expect.stringMatching(/^Drafts of the .* run \(3\)\. Tap Publish .*"1 2 5"/),
      "1. RBI holds the repo rate",
      "2. SEBI warns PNB's former CFO",
      "3. Camlin plans a rights issue",
    ]);
    expect(sent[0]!.buttons).toBeUndefined();
    expect(sent[2]!.buttons).toEqual([
      [
        { text: "✅ Publish", callback_data: "p:run1:2" },
        { text: "❌ Skip", callback_data: "s:run1:2" },
      ],
    ]);
    expect(await notifyDrafts("2026-12-17T00:00:00Z")).toBe(false); // same run: not again
    expect(sent).toHaveLength(4);
  });

  it("never goes back to an older run's list when the newest run is deleted", async () => {
    const morning = { id: "run1", createdAt: new Date("2026-12-22T02:30:00Z") };
    latestRun = morning;
    await notifyDrafts("2026-12-17T00:00:00Z");
    latestRun = { id: "test9", createdAt: new Date("2026-12-22T08:00:00Z") }; // a test run
    expect(await notifyDrafts("2026-12-17T00:00:00Z")).toBe(true);
    sent = [];
    latestRun = morning; // the test run deleted: the morning run is the latest again
    expect(await notifyDrafts("2026-12-17T00:00:00Z")).toBe(false);
    expect(sent).toEqual([]);
    latestRun = { id: "run2", createdAt: new Date("2026-12-22T13:00:00Z") }; // the evening run
    expect(await notifyDrafts("2026-12-17T00:00:00Z")).toBe(true);
  });

  it("goes by the sending time for a list saved before the run time was kept", async () => {
    list = {
      runId: "gone",
      candidateIds: [],
      headlines: [],
      sentAt: "2026-12-22T08:00:00.000Z",
    };
    latestRun = { id: "run1", createdAt: new Date("2026-12-22T02:30:00Z") };
    expect(await notifyDrafts("2026-12-17T00:00:00Z")).toBe(false);
  });

  it("isn't sent without a finished run or without chats", async () => {
    latestRun = null;
    expect(await notifyDrafts("2026-12-17T00:00:00Z")).toBe(false);
    latestRun = { id: "run1", createdAt: new Date() };
    chatIds = [];
    expect(await notifyDrafts("2026-12-17T00:00:00Z")).toBe(false);
  });
});

describe("choosing drafts", () => {
  beforeEach(async () => {
    await notifyDrafts("2026-12-17T00:00:00Z");
    sent = [];
  });

  it("chooses the numbers replied, and more later from the same list", async () => {
    await say("1 3");
    expect(isChosen(articles.get("c1")!)).toBe(true);
    expect(articles.has("c2")).toBe(false);
    expect(isChosen(articles.get("c3")!)).toBe(true);
    expect(articles.get("c1")!.history[0]!.note).toBe("Autopilot: chosen on Telegram by Vikram.");
    expect(lastReply()).toMatch(/^Chosen: 1, 3\. Publishing starts within 5 minutes/);
    await say("2 3 7");
    expect(isChosen(articles.get("c2")!)).toBe(true);
    expect(lastReply()).toBe(
      "Chosen: 2. Publishing starts within 5 minutes, then one every 5 minutes.\n" +
        "Already chosen: 3.\nNot in the list (1-3): 7.",
    );
  });

  it("all chooses every draft; a published one isn't chosen again", async () => {
    await say("2");
    articles.get("c2")!.wordpress = { postId: 1 } as Article["wordpress"];
    await say("all");
    expect(lastReply()).toMatch(/^Chosen: 1, 3\.[^]*\nAlready published or rejected: 2\.$/);
  });

  it("answers /start with the chat id, and ignores other chats", async () => {
    await say("/start", "999");
    expect(lastReply()).toMatch(/Your chat id is 999\. Add it to TELEGRAM_CHAT_IDS/);
    sent = [];
    await say("1", "999");
    expect(sent).toEqual([]);
    expect(articles.size).toBe(0);
  });

  const tap = (data: string, chatId = ME) =>
    handleTelegramUpdate(
      {
        callback_query: {
          id: "cb1",
          data,
          from: { first_name: "Vikram" },
          message: { message_id: 42, chat: { id: Number(chatId) } },
        },
      },
      async () => "autopilot-user",
    );

  it("Publish under a draft chooses it and says so in its message", async () => {
    await tap("p:run1:2");
    expect(isChosen(articles.get("c2")!)).toBe(true);
    expect(answers).toEqual(["Chosen by Vikram: published within 5 minutes of the one before"]);
    expect(edits).toEqual([
      {
        messageId: 42,
        text: "2. SEBI warns PNB's former CFO\n✅ Chosen by Vikram: published within 5 minutes of the one before",
        buttons: [],
      },
    ]);
    await tap("p:run1:2"); // a second tap
    expect(answers.at(-1)).toBe("Already chosen");
  });

  it("Skip leaves it, with a button to publish it after all", async () => {
    await tap("s:run1:1");
    expect(articles.has("c1")).toBe(false);
    expect(edits[0]).toEqual({
      messageId: 42,
      text: "1. RBI holds the repo rate\n❌ Skipped by Vikram",
      buttons: [[{ text: "✅ Publish after all", callback_data: "p:run1:1" }]],
    });
    await tap("p:run1:1");
    expect(isChosen(articles.get("c1")!)).toBe(true);
  });

  it("Try again under a hold starts Fix with AI over, once", async () => {
    const id = "0b9e3c1e-1111-4222-8333-444455556666";
    articles.set("h1", {
      id,
      candidateId: "h1",
      headline: "Buy XYZ now",
      status: "draft",
      version: 2,
      history: [{ kind: "autopilot", note: "Autopilot: held for an editor: investment advice." }],
      wordpress: null,
    } as unknown as Article);
    await tap(`r:${id}`);
    expect(answers).toEqual(["Trying again."]);
    expect(articles.get("h1")!.history.at(-1)!.note).toBe(
      "Autopilot: try again, asked by Vikram on Telegram.",
    );
    expect(edits[0]!.text).toMatch(/^Held: Buy XYZ now\n🔁 Vikram asked to try again/);
    await tap(`r:${id}`); // not held any more
    expect(answers.at(-1)).toBe("It isn't held any more.");
    await tap(`r:${id}`, "999");
    expect(answers.at(-1)).toBe("This chat can't choose drafts.");
  });

  it("keeps an older list's buttons working after a newer run's list", async () => {
    const morning = list!;
    archive.set("run1", morning);
    list = {
      runId: "run2-evening",
      candidateIds: ["e1"],
      headlines: ["Evening story"],
      sentAt: "2026-12-22T13:00:00Z",
    };
    await tap("p:run1:3"); // the morning list's third draft, tapped after the evening list
    expect(isChosen(articles.get("c3")!)).toBe(true);
    expect(edits.at(-1)!.text).toMatch(/^3\. Camlin plans a rights issue\n✅ Chosen by Vikram/);
  });

  it("says when a run's drafts are gone, and ignores taps from other chats", async () => {
    await tap("p:oldrun00:1");
    expect(answers).toEqual(["This run's drafts are no longer kept (old runs are cleaned up)."]);
    await tap("p:run1:1", "999");
    expect(answers.at(-1)).toBe("This chat can't choose drafts.");
    expect(articles.size).toBe(0);
  });

  it("explains what to reply to anything else", async () => {
    await say("kya hua?");
    expect(lastReply()).toMatch(/Tap Publish under a draft, or reply with the numbers/);
  });
});

describe("connecting the bot", () => {
  it("points the webhook at the production site by itself, checking at most hourly", async () => {
    vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "lemonn-cms.vercel.app");
    const t0 = Date.parse("2026-12-22T08:00:00Z");
    await ensureTelegramWebhook(t0);
    expect(tg.setTelegramWebhook).toHaveBeenCalledWith(
      expect.anything(),
      "https://lemonn-cms.vercel.app/api/telegram/webhook",
    );
    vi.mocked(tg.setTelegramWebhook).mockClear();
    await ensureTelegramWebhook(t0 + 10 * 60_000); // within the hour: not even asked
    expect(tg.getTelegramWebhook).toHaveBeenCalledTimes(1);
    vi.mocked(tg.getTelegramWebhook).mockResolvedValueOnce(
      "https://lemonn-cms.vercel.app/api/telegram/webhook",
    );
    await ensureTelegramWebhook(t0 + 61 * 60_000); // already right: left alone
    expect(tg.setTelegramWebhook).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });
});
