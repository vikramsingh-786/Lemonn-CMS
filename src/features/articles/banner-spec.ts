import { ICON_KEYS } from "./banner-icons";

/**
 * What a Lemonn template banner says. The story reader (a text model) writes it from the story; the
 * editor can change it as plain lines (see toLines); the server draws it with real text, so nothing
 * is misspelt or invented by an image model.
 */
export type BannerSpec = {
  /** steps: a 2-3 step flow (rules, processes); stat: one big number; point: one key message. */
  layout: "steps" | "stat" | "point";
  title: string;
  steps: { icon: string; label: string; detail: string }[];
  stat: {
    icon: string;
    value: string;
    change: string;
    direction: "up" | "down" | "flat";
    label: string;
  } | null;
  point: { icon: string; text: string } | null;
  note: { kind: "risk" | "key"; text: string } | null;
};

/** How long each text may be, so it fits the 1200×630 template. */
export const LIMITS = {
  title: 64,
  stepLabel: 28,
  stepDetail: 52,
  statValue: 10,
  statChange: 16,
  statLabel: 70,
  point: 140,
  note: 110,
} as const;

const clip = (text: unknown, max: number): string => {
  const t = typeof text === "string" ? text.replace(/\s+/g, " ").trim() : "";
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
};
const icon = (key: unknown, fallback = "chart"): string =>
  typeof key === "string" && ICON_KEYS.includes(key.trim().toLowerCase())
    ? key.trim().toLowerCase()
    : fallback;

/**
 * Cleans whatever the story reader or the editor gave into a spec that fits: unknown icons become
 * a chart, long text is cut, and a layout without its parts falls back to a key point.
 */
export function normaliseSpec(
  raw: unknown,
  fallbackTitle: string,
  fallbackPoint: string,
): BannerSpec {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const title = clip(r.title, LIMITS.title) || clip(fallbackTitle, LIMITS.title);
  const steps = (Array.isArray(r.steps) ? r.steps : [])
    .map((s: Record<string, unknown>) => ({
      icon: icon(s?.icon),
      label: clip(s?.label, LIMITS.stepLabel),
      detail: clip(s?.detail, LIMITS.stepDetail),
    }))
    .filter((s) => s.label)
    .slice(0, 3);
  const st = (r.stat && typeof r.stat === "object" ? r.stat : null) as Record<
    string,
    unknown
  > | null;
  const stat =
    st && clip(st.value, LIMITS.statValue)
      ? {
          icon: icon(st.icon),
          value: clip(st.value, LIMITS.statValue),
          change: clip(st.change, LIMITS.statChange),
          direction: (["up", "down"].includes(String(st.direction)) ? st.direction : "flat") as
            "up" | "down" | "flat",
          label: clip(st.label, LIMITS.statLabel),
        }
      : null;
  const pt = (r.point && typeof r.point === "object" ? r.point : null) as Record<
    string,
    unknown
  > | null;
  const nt = (r.note && typeof r.note === "object" ? r.note : null) as Record<
    string,
    unknown
  > | null;
  const note =
    nt && clip(nt.text, LIMITS.note)
      ? {
          kind: (nt.kind === "risk" ? "risk" : "key") as "risk" | "key",
          text: clip(nt.text, LIMITS.note),
        }
      : null;
  let layout: BannerSpec["layout"] =
    r.layout === "steps" ? "steps" : r.layout === "stat" ? "stat" : "point";
  if (layout === "steps" && steps.length < 2) layout = "point";
  if (layout === "stat" && !stat) layout = "point";
  const point =
    layout === "point"
      ? {
          icon: icon(pt?.icon),
          text: clip(pt?.text, LIMITS.point) || clip(fallbackPoint, LIMITS.point),
        }
      : null;
  return {
    layout,
    title,
    steps: layout === "steps" ? steps : [],
    stat: layout === "stat" ? stat : null,
    point,
    note,
  };
}

/** The spec as plain lines, for the editor's text box (and stored as the image's prompt). */
export function toLines(spec: BannerSpec): string {
  const lines = [`layout: ${spec.layout}`, `title: ${spec.title}`];
  for (const s of spec.steps) lines.push(`step: ${s.icon} | ${s.label} | ${s.detail}`);
  if (spec.stat)
    lines.push(
      `stat: ${spec.stat.icon} | ${spec.stat.value} | ${spec.stat.change} | ${spec.stat.direction} | ${spec.stat.label}`,
    );
  if (spec.point) lines.push(`point: ${spec.point.icon} | ${spec.point.text}`);
  if (spec.note) lines.push(`note: ${spec.note.kind} | ${spec.note.text}`);
  return lines.join("\n");
}

/** Reads the editor's lines back (see toLines); anything unreadable is left out. */
export function fromLines(text: string, fallbackTitle: string, fallbackPoint: string): BannerSpec {
  const raw: Record<string, unknown> & { steps: unknown[] } = { steps: [] };
  for (const line of text.split("\n")) {
    const m = /^\s*(layout|title|step|stat|point|note)\s*:\s*(.*)$/i.exec(line);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    const parts = m[2]!.split("|").map((p) => p.trim());
    if (key === "layout") raw.layout = parts[0]?.toLowerCase();
    else if (key === "title") raw.title = m[2];
    else if (key === "step") raw.steps.push({ icon: parts[0], label: parts[1], detail: parts[2] });
    else if (key === "stat")
      raw.stat = {
        icon: parts[0],
        value: parts[1],
        change: parts[2],
        direction: parts[3]?.toLowerCase(),
        label: parts[4],
      };
    else if (key === "point") raw.point = { icon: parts[0], text: parts.slice(1).join(" | ") };
    else if (key === "note")
      raw.note = { kind: parts[0]?.toLowerCase(), text: parts.slice(1).join(" | ") };
  }
  return normaliseSpec(raw, fallbackTitle, fallbackPoint);
}

/** True when the text looks like banner lines (not an older picture description). */
export const isBannerLines = (text: string) => /^\s*layout\s*:/im.test(text);

/** How the story reader is asked to fill the template. */
export const SPEC_INSTRUCTION = [
  "You design a minimalist news banner for Lemonn, an Indian investing app. Read the story and",
  "reply with ONLY a JSON object, no other text, in this shape:",
  '{"layout":"steps"|"stat"|"point","title":"...","steps":[{"icon":"...","label":"...","detail":"..."}],',
  '"stat":{"icon":"...","value":"...","change":"...","direction":"up"|"down"|"flat","label":"..."},',
  '"point":{"icon":"...","text":"..."},"note":{"kind":"risk"|"key","text":"..."}}',
  "Choose the layout: steps for rules, processes and how something works (2 or 3 steps);",
  "stat when one number is the news (a rate, a price, a deal size, growth %); point otherwise.",
  "Fill only the parts of the chosen layout; note is optional (one risk or key takeaway).",
  `Limits: title ${LIMITS.title} characters, step label ${LIMITS.stepLabel}, step detail ${LIMITS.stepDetail},`,
  `stat value ${LIMITS.statValue} (e.g. "6.00%", "₹682 Cr"), stat change ${LIMITS.statChange} (e.g. "+50 bps"),`,
  `stat label ${LIMITS.statLabel}, point text ${LIMITS.point}, note ${LIMITS.note}.`,
  "Use only facts and numbers stated in the story; never invent figures. Plain, neutral wording,",
  "no advice. Title in Title Case, short and specific.",
  `Icons: one of ${ICON_KEYS.join(", ")}.`,
].join(" ");

/** The first JSON object in the model's reply (it sometimes adds a code fence or a sentence). */
export function parseSpecReply(reply: string): unknown {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(reply.slice(start, end + 1));
  } catch {
    return null;
  }
}
