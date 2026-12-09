// /articles filters: approved articles split into "to send" and "in WordPress".
import { describe, expect, it } from "vitest";
import { hasOpenWork, listView, needsSend } from "@/features/articles/list-view";

const a = (
  status: "draft" | "ready" | "rejected",
  wordpressStatus: string | null,
  needsSend: boolean,
) => ({
  status,
  wordpressStatus,
  needsSend,
});

describe("listView", () => {
  it("keeps editing and rejected articles in their own views, sent or not", () => {
    expect(listView(a("draft", null, false))).toBe("draft");
    expect(listView(a("draft", "draft", false))).toBe("draft"); // reopened after sending
    expect(listView(a("rejected", "draft", false))).toBe("rejected");
  });

  it("puts an approved article in WordPress only when it was sent and nothing changed since", () => {
    expect(listView(a("ready", null, true))).toBe("to_send"); // never sent
    expect(listView(a("ready", "draft", true))).toBe("to_send"); // text or image changed
    expect(listView(a("ready", "draft", false))).toBe("sent");
    expect(listView(a("ready", "", false))).toBe("sent"); // sent, status unknown
  });
});

describe("needsSend and hasOpenWork", () => {
  const row = (o: Partial<Parameters<typeof needsSend>[0]> = {}) => ({
    status: "ready",
    version: 3,
    wpPostId: 10,
    lastSentVersion: 3,
    image: { wpMediaId: 5 },
    ...o,
  });

  it("is due for approved articles never sent, edited since, or with a new image", () => {
    expect(needsSend(row())).toBe(false);
    expect(needsSend(row({ wpPostId: null, lastSentVersion: null }))).toBe(true);
    expect(needsSend(row({ version: 4 }))).toBe(true);
    expect(needsSend(row({ image: { wpMediaId: null } }))).toBe(true);
    expect(needsSend(row({ image: null }))).toBe(false);
    expect(needsSend(row({ status: "draft", wpPostId: null }))).toBe(false);
  });

  it("counts editing and unsent approved articles as open work", () => {
    expect(hasOpenWork(row({ status: "draft" }))).toBe(true);
    expect(hasOpenWork(row({ wpPostId: null, lastSentVersion: null }))).toBe(true);
    expect(hasOpenWork(row())).toBe(false);
    expect(hasOpenWork(row({ status: "rejected", wpPostId: null }))).toBe(false);
  });
});
