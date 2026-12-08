import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { ImageResponse } from "next/og";
import { BANNER_ICONS } from "./banner-icons";
import type { BannerSpec } from "./banner-spec";

/** Lemonn brand: the logo's navy and green. */
const NAVY = "#1a1e2e";
const GREEN = "#a1e600";
const GREEN_DARK = "#7fb800";
const GREEN_SOFT = "#f1fbd9";
const GREY = "#5b6272";
const LINE = "#e6e8ec";
const CARD = "#f6f7f9";
const RED = "#e5484d";

export const BANNER_WIDTH = 1200;
export const BANNER_HEIGHT = 630;
/** The white tab behind the logo on generated pictures. */
const LOGO_TAB_WIDTH = 166;

/** Fonts and logo ship with the app (next.config traces this folder into the image route). */
const ASSETS = path.join(process.cwd(), "src/features/articles/banner-assets");
let assets: Promise<{
  fonts: { name: string; data: ArrayBuffer; weight: 400 | 600 | 800; style: "normal" }[];
  logo: string;
}> | null = null;
function loadAssets() {
  assets ??= (async () => {
    const font = async (file: string, weight: 400 | 600 | 800, name = "Inter") => {
      const b = await readFile(path.join(ASSETS, file));
      return {
        name,
        data: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer,
        weight,
        style: "normal" as const,
      };
    };
    const fonts = await Promise.all(
      ([400, 600, 800] as const).flatMap((w) => [
        font(`inter-latin-${w}-normal.woff`, w),
        // ₹ and other currency signs.
        font(`inter-latin-ext-${w}-normal.woff`, w, "Inter Ext"),
      ]),
    );
    const logo = `data:image/png;base64,${(await readFile(path.join(ASSETS, "lemonn-logo.png"))).toString("base64")}`;
    return { fonts, logo };
  })();
  return assets;
}

function Icon({ name, size, color }: { name: string; size: number; color: string }) {
  const nodes = BANNER_ICONS[name] ?? BANNER_ICONS.chart!;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {nodes.map(([tag, attrs], i) => {
        const Tag = tag as "path";
        return <Tag key={i} {...(attrs as Record<string, string>)} />;
      })}
    </svg>
  );
}

function IconBadge({
  name,
  size = 72,
  background = GREEN_SOFT,
}: {
  name: string;
  size?: number;
  background?: string;
}) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: background,
      }}
    >
      <Icon name={name} size={size * 0.5} color={NAVY} />
    </div>
  );
}

function Steps({ steps }: { steps: BannerSpec["steps"] }) {
  return (
    <div style={{ display: "flex", alignItems: "stretch", gap: 18, width: "100%" }}>
      {steps.map((s, i) => (
        <div key={i} style={{ display: "flex", alignItems: "center", gap: 18, flex: 1 }}>
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              flex: 1,
              height: "100%",
              borderRadius: 20,
              border: `2px solid ${i === steps.length - 1 ? GREEN : LINE}`,
              backgroundColor: i === steps.length - 1 ? GREEN_SOFT : "#ffffff",
              padding: "26px 24px",
              gap: 14,
            }}
          >
            <IconBadge
              name={s.icon}
              size={64}
              background={i === steps.length - 1 ? "#ffffff" : GREEN_SOFT}
            />
            <div
              style={{
                display: "flex",
                fontSize: 28,
                fontWeight: 800,
                color: NAVY,
                lineHeight: 1.15,
              }}
            >
              {s.label}
            </div>
            {s.detail && (
              <div style={{ display: "flex", fontSize: 21, color: GREY, lineHeight: 1.3 }}>
                {s.detail}
              </div>
            )}
          </div>
          {i < steps.length - 1 && <Icon name="arrow" size={34} color={GREEN_DARK} />}
        </div>
      ))}
    </div>
  );
}

function Stat({ stat }: { stat: NonNullable<BannerSpec["stat"]> }) {
  const color = stat.direction === "up" ? GREEN_DARK : stat.direction === "down" ? RED : GREY;
  const arrow = stat.direction === "up" ? "↑" : stat.direction === "down" ? "↓" : "";
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 40,
        width: "100%",
        borderRadius: 24,
        backgroundColor: CARD,
        padding: "34px 40px",
      }}
    >
      <IconBadge name={stat.icon} size={120} />
      <div style={{ display: "flex", flexDirection: "column", gap: 10, flex: 1 }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 24 }}>
          <div
            style={{ display: "flex", fontSize: 104, fontWeight: 800, color: NAVY, lineHeight: 1 }}
          >
            {stat.value}
          </div>
          {stat.change && (
            <div
              style={{
                display: "flex",
                fontSize: 34,
                fontWeight: 800,
                color,
                padding: "6px 18px",
                borderRadius: 999,
                backgroundColor: stat.direction === "down" ? "#fdeced" : GREEN_SOFT,
              }}
            >
              {`${arrow} ${stat.change}`.trim()}
            </div>
          )}
        </div>
        <div style={{ display: "flex", fontSize: 28, color: GREY, lineHeight: 1.3 }}>
          {stat.label}
        </div>
      </div>
    </div>
  );
}

function Point({ point }: { point: NonNullable<BannerSpec["point"]> }) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 36,
        width: "100%",
        borderRadius: 24,
        backgroundColor: CARD,
        padding: "34px 40px",
      }}
    >
      <IconBadge name={point.icon} size={120} />
      <div
        style={{
          display: "flex",
          flex: 1,
          fontSize: 36,
          fontWeight: 600,
          color: NAVY,
          lineHeight: 1.3,
        }}
      >
        {point.text}
      </div>
    </div>
  );
}

function Banner({ spec, category, logo }: { spec: BannerSpec; category: string; logo: string }) {
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        width: "100%",
        height: "100%",
        backgroundColor: "#ffffff",
        padding: "44px 56px",
        fontFamily: "Inter, Inter Ext",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        {/* eslint-disable-next-line @next/next/no-img-element -- rendered by next/og, not the browser */}
        <img src={logo} width={168} height={48} alt="" />
        {category && (
          <div
            style={{
              display: "flex",
              fontSize: 20,
              fontWeight: 600,
              color: NAVY,
              padding: "8px 18px",
              borderRadius: 999,
              border: `2px solid ${LINE}`,
            }}
          >
            {category}
          </div>
        )}
      </div>
      <div
        style={{
          display: "flex",
          marginTop: 30,
          fontSize: spec.title.length > 44 ? 50 : 58,
          fontWeight: 800,
          color: NAVY,
          lineHeight: 1.1,
          letterSpacing: -1,
        }}
      >
        {spec.title}
      </div>
      <div
        style={{
          display: "flex",
          width: 120,
          height: 8,
          marginTop: 18,
          borderRadius: 4,
          backgroundColor: GREEN,
        }}
      />
      <div style={{ display: "flex", flex: 1, alignItems: "center", marginTop: 26 }}>
        {spec.layout === "steps" && <Steps steps={spec.steps} />}
        {spec.layout === "stat" && spec.stat && <Stat stat={spec.stat} />}
        {spec.layout === "point" && spec.point && <Point point={spec.point} />}
      </div>
      {spec.note && (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 16,
            marginTop: 20,
            padding: "14px 22px",
            borderRadius: 16,
            backgroundColor: CARD,
          }}
        >
          <Icon
            name={spec.note.kind === "risk" ? "warning" : "idea"}
            size={30}
            color={GREEN_DARK}
          />
          <div style={{ display: "flex", fontSize: 24, fontWeight: 800, color: NAVY }}>
            {spec.note.kind === "risk" ? "Risk" : "Key point"}
          </div>
          <div style={{ display: "flex", width: 2, height: 30, backgroundColor: LINE }} />
          <div style={{ display: "flex", flex: 1, fontSize: 22, color: GREY, lineHeight: 1.3 }}>
            {spec.note.text}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Puts a generated picture on a 1200×630 banner (filled and centred) with the Lemonn logo in the
 * bottom centre on a small white tab: the only branding.
 */
export async function brandImage(picture: {
  data: Uint8Array;
  mimeType: string;
}): Promise<Uint8Array<ArrayBuffer>> {
  const { fonts, logo } = await loadAssets();
  const src = `data:${picture.mimeType};base64,${Buffer.from(picture.data).toString("base64")}`;
  const response = new ImageResponse(
    <div style={{ display: "flex", position: "relative", width: "100%", height: "100%" }}>
      {/* eslint-disable-next-line @next/next/no-img-element -- rendered by next/og, not the browser */}
      <img
        src={src}
        width={BANNER_WIDTH}
        height={BANNER_HEIGHT}
        alt=""
        style={{ width: "100%", height: "100%", objectFit: "cover", objectPosition: "center" }}
      />
      {/*
        Bottom centre: websites crop banners from the sides (16:9 cards, near-square thumbnails),
        so a corner logo gets cut; the centre survives every centred crop.
      */}
      <div
        style={{
          display: "flex",
          position: "absolute",
          bottom: 28,
          left: (BANNER_WIDTH - LOGO_TAB_WIDTH) / 2,
          width: LOGO_TAB_WIDTH,
          justifyContent: "center",
          padding: "10px 0",
          borderRadius: 14,
          backgroundColor: "rgba(255,255,255,0.92)",
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- rendered by next/og */}
        <img src={logo} width={126} height={36} alt="" />
      </div>
    </div>,
    { width: BANNER_WIDTH, height: BANNER_HEIGHT, fonts },
  );
  return new Uint8Array(await response.arrayBuffer());
}

/** Draws the banner as a 1200×630 PNG (real text, Lemonn logo and colours). */
export async function renderBanner(
  spec: BannerSpec,
  category: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const { fonts, logo } = await loadAssets();
  const response = new ImageResponse(<Banner spec={spec} category={category} logo={logo} />, {
    width: BANNER_WIDTH,
    height: BANNER_HEIGHT,
    fonts,
  });
  return new Uint8Array(await response.arrayBuffer());
}
