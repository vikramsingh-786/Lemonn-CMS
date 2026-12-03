// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { prefixLines, wrapSelection } from "@/features/articles/editing";
import { ArticleBody, parseBlocks } from "@/features/articles/markdown";

describe("article body format", () => {
  it("parses paragraphs, headings, lists and quotes", () => {
    const blocks = parseBlocks(
      "Intro line one\nline two\n\n## Results\n\n- Revenue up\n- Profit up\n\n1. First\n2. Second\n\n> A quote\n\n### Outlook",
    );
    expect(blocks).toEqual([
      { type: "p", text: "Intro line one line two" },
      { type: "h2", text: "Results" },
      { type: "ul", items: ["Revenue up", "Profit up"] },
      { type: "ol", items: ["First", "Second"] },
      { type: "quote", text: "A quote" },
      { type: "h3", text: "Outlook" },
    ]);
  });

  it("renders bold/italic as elements and never injects HTML", () => {
    const { container } = render(
      <ArticleBody
        source={"Profit **rose 52%** to *record* levels <img src=x onerror=alert(1)>"}
      />,
    );
    expect(container.querySelector("strong")?.textContent).toBe("rose 52%");
    expect(container.querySelector("em")?.textContent).toBe("record");
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("<img src=x onerror=alert(1)>");
  });
});

describe("toolbar edits", () => {
  it("wraps the selection, or inserts a placeholder", () => {
    expect(wrapSelection("Profit rose", 7, 11, "**", "bold")).toEqual({
      value: "Profit **rose**",
      selectionStart: 9,
      selectionEnd: 13,
    });
    expect(wrapSelection("ab", 1, 1, "*", "text").value).toBe("a*text*b");
  });

  it("toggles headings and lists on the selected lines, numbering ordered lists", () => {
    const text = "Intro\nRevenue up\nProfit up\nEnd";
    const start = text.indexOf("Revenue");
    const end = text.indexOf("Profit up") + 3;
    const listed = prefixLines(text, start, end, "- ");
    expect(listed.value).toBe("Intro\n- Revenue up\n- Profit up\nEnd");
    expect(prefixLines(listed.value, listed.selectionStart, listed.selectionEnd, "- ").value).toBe(
      text,
    ); // toggles off
    expect(prefixLines(text, start, end, "1. ").value).toBe(
      "Intro\n1. Revenue up\n2. Profit up\nEnd",
    );
    expect(prefixLines("Results", 0, 0, "## ").value).toBe("## Results");
    expect(prefixLines("- item", 0, 0, "## ").value).toBe("## item"); // switches the line's kind
  });
});
