// /articles filters: approved articles split into "to send" and "in WordPress".
import { describe, expect, it } from "vitest";
import { listView } from "@/features/articles/list-view";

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
