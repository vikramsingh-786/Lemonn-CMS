/**
 * The one body format every article has, which lemonn-website renders: an introduction without a
 * heading, then these "## " sections in this order, "- " bullets under Key details and Key
 * takeaways, and "### …?" questions with their answers under FAQs. Pure functions (client-safe).
 *
 * Until Dec 2026 the AI sometimes wrote its own headings, bold labels, numbered lists or a question
 * with its answer on the next line (no blank line), which the Markdown reader joins into one
 * paragraph: such an article looked broken on the website.
 */

/** The sections, in order, with their exact headings. */
export const BODY_SECTIONS = [
  "What happened",
  "Key details",
  "Background",
  "Why it matters",
  "What it means for investors",
  "What's next",
  "Key takeaways",
  "FAQs",
] as const;
export type BodySection = (typeof BODY_SECTIONS)[number];

/** Other names the AI or an editor uses for a section. */
const ALIASES: [RegExp, BodySection][] = [
  [
    /^(what happened|the development|details of the (deal|development|announcement))$/,
    "What happened",
  ],
  [/^(key|important|other|more) details$|^key (facts|figures|terms)$|^details$/, "Key details"],
  [/^(background|background and context|context)$/, "Background"],
  [
    /^(why (it|this|does this|does it) matters?|why this is important|significance)$/,
    "Why it matters",
  ],
  [
    /^(what (it|this) means for investors|impact on investors( and markets)?|investor impact|what investors should know)$/,
    "What it means for investors",
  ],
  [/^(what'?s next|what next|next steps|the road ahead|outlook)$/, "What's next"],
  [/^key takeaways?$|^takeaways$|^highlights$/, "Key takeaways"],
  [/^(faqs?|frequently asked questions)$/, "FAQs"],
];

/** The section a heading names, whatever its case, quotes or trailing colon. */
export function sectionOf(heading: string): BodySection | null {
  const name = heading
    .toLowerCase()
    .replace(/[’`]/g, "'")
    .replace(/[*_:?]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  for (const [re, section] of ALIASES) if (re.test(name)) return section;
  return null;
}

type Line = { kind: "h2" | "h3" | "bullet" | "text"; text: string };

/** A line as a heading, bullet or text, with bold markers and list numbers dropped. */
function readLine(raw: string): Line {
  let l = raw.trim();
  const heading = /^#{1,6}\s+(.*)$/.exec(l);
  // A line that is all bold ("**What happened**") is a heading too.
  const bold = /^\*\*([^*]+)\*\*:?$/.exec(l) ?? /^__([^_]+)__:?$/.exec(l);
  if (heading || bold) {
    const text = (heading?.[1] ?? bold![1]!).replace(/\*\*|__/g, "").trim();
    return { kind: sectionOf(text) ? "h2" : "h3", text };
  }
  if (/^([-*•–]|\d+[.)])\s+/.test(l)) {
    l = l.replace(/^([-*•–]|\d+[.)])\s+/, "");
    return { kind: "bullet", text: l.replace(/\*\*|__/g, "").trim() };
  }
  return { kind: "text", text: l.replace(/\*\*|__/g, "").trim() };
}

/** "Q: What is…?" / "Q1. What is…?" → "What is…?"; "A: It is…" → "It is…". */
const stripQ = (s: string) => s.replace(/^q(uestion)?\s*\d*\s*[:.)-]\s*/i, "").trim();
const stripA = (s: string) => s.replace(/^a(nswer)?\s*\d*\s*[:.)-]\s*/i, "").trim();

/**
 * The body in the fixed format: canonical section headings in order (sections it lacks stay
 * missing: bodyFormatProblems names them), one blank line between blocks, "- " bullets, no bold,
 * FAQ questions as "### …?" headings each followed by its answer. Unknown headings outside the
 * FAQs become text. Idempotent.
 */
export function normalizeBody(body: string): string {
  const intro: string[][] = [];
  const sections = new Map<BodySection, string[][]>();
  let current: string[][] = intro;
  let section: BodySection | null = null;
  let para: string[] = [];
  let list: string[] = [];
  const flush = () => {
    if (para.length) current.push([para.join(" ")]);
    if (list.length) current.push(list.map((b) => `- ${b}`));
    para = [];
    list = [];
  };

  for (const raw of body.replace(/\r\n/g, "\n").split("\n")) {
    if (!raw.trim()) {
      flush();
      continue;
    }
    const line = readLine(raw);
    // FAQs is the last section: a question there ("What's next?") is a question, not a section.
    const named: BodySection | null =
      line.kind === "h2" && !(section === "FAQs" && line.text.trim().endsWith("?"))
        ? sectionOf(line.text)
        : null;
    if (named) {
      flush();
      section = named;
      current = sections.get(named) ?? [];
      sections.set(named, current);
      continue;
    }
    if (section === "FAQs") {
      const isQuestion =
        (line.kind !== "text" || /^q(uestion)?\s*\d*\s*[:.)-]/i.test(line.text)) &&
        stripQ(line.text).endsWith("?");
      if (isQuestion) {
        flush();
        current.push([`### ${stripQ(line.text)}`]);
        continue;
      }
      if (list.length) flush();
      para.push(stripA(line.text));
      continue;
    }
    if (line.kind === "bullet") {
      if (para.length) flush();
      list.push(line.text);
      continue;
    }
    // An unknown heading, or text: a paragraph line.
    if (list.length) flush();
    if (line.kind === "h3") {
      flush();
      current.push([line.text]);
      continue;
    }
    para.push(line.text);
  }
  flush();

  const blocks: string[] = intro.map((b) => b.join("\n"));
  for (const name of BODY_SECTIONS) {
    const content = sections.get(name);
    if (!content) continue;
    blocks.push(`## ${name}`, ...content.map((b) => b.join("\n")));
  }
  return blocks.filter((b) => b.trim()).join("\n\n");
}

/** What keeps a body from the fixed format, in words for the checks ("" problems = none). */
export function bodyFormatProblems(body: string): string[] {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const headings = lines.filter((l) => /^##\s/.test(l)).map((l) => l.replace(/^##\s+/, "").trim());
  const problems: string[] = [];
  const firstBlock = lines.find((l) => l.trim());
  if (!firstBlock || /^#/.test(firstBlock.trim()))
    problems.push("no introduction before the first section");
  const missing = BODY_SECTIONS.filter((s) => !headings.includes(s));
  if (missing.length) problems.push(`missing sections: ${missing.join(", ")}`);
  const unknown = headings.filter((h) => !(BODY_SECTIONS as readonly string[]).includes(h));
  if (unknown.length) problems.push(`other sections: ${unknown.join(", ")}`);
  const order = headings.filter((h) => (BODY_SECTIONS as readonly string[]).includes(h));
  const sorted = [...order].sort(
    (a, b) => BODY_SECTIONS.indexOf(a as BodySection) - BODY_SECTIONS.indexOf(b as BodySection),
  );
  if (order.join("|") !== sorted.join("|")) problems.push("sections out of order");

  // A heading with nothing under it, and an FAQ question without its answer.
  const empty: string[] = [];
  let unanswered = 0;
  lines.forEach((line, i) => {
    const next = lines.slice(i + 1).find((l) => l.trim());
    const h2 = /^##\s+(.*)$/.exec(line);
    if (h2 && (!next || /^##\s/.test(next))) empty.push(h2[1]!.trim());
    if (/^###\s/.test(line) && (!next || /^#{2,3}\s/.test(next))) unanswered++;
  });
  if (empty.length) problems.push(`empty sections: ${empty.join(", ")}`);
  if (unanswered)
    problems.push(`${unanswered} FAQ question${unanswered === 1 ? "" : "s"} without an answer`);
  return problems;
}

/**
 * The holes in a body that the reader would see on the website: a missing section, a heading with
 * nothing under it, an FAQ question without its answer. (Order and other headings normalizeBody
 * fixes on its own.) A draft with holes is drafted again; an article with holes isn't sent.
 */
export function bodyHoles(body: string): string[] {
  return bodyFormatProblems(body).filter((p) =>
    /^(missing sections|empty sections|no introduction)|without an answer$/.test(p),
  );
}
