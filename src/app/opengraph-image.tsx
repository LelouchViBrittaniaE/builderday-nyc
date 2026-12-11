import { ImageResponse } from "next/og";

export const alt =
  "Split or Steal: NYC. Who does the dishes? Chip in or bail.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

// Colours from src/app/globals.css
const BG = "#090a0b";
const FG = "#f4f2ed";
const MUTED = "#a0a3a6";
const ACCENT = "#d9ef9d";
const STEAL = "#c7b5f2";
const BORDER = "#2a2d30";

// Same split-coin mark as src/app/icon.svg (inline data URI, no fetch).
const COIN = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><clipPath id="l"><polygon points="0,0 38,0 26,64 0,64"/></clipPath><clipPath id="r"><polygon points="42,0 64,0 64,64 30,64"/></clipPath></defs><circle cx="32" cy="32" r="21" fill="#d9ef9d" clip-path="url(#l)"/><circle cx="32" cy="32" r="21" fill="#ff8a6b" clip-path="url(#r)"/></svg>`;

const pill = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  width: 360,
  height: 112,
  borderRadius: 56,
  fontSize: 48,
  fontWeight: 900,
  letterSpacing: 2,
} as const;

export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "56px 72px",
          background: BG,
          color: FG,
          fontFamily: "sans-serif",
        }}
      >
        <div style={{ display: "flex", alignItems: "center" }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={`data:image/svg+xml;utf8,${encodeURIComponent(COIN)}`}
            width={112}
            height={112}
            alt=""
            style={{ marginLeft: -18 }}
          />
          <div
            style={{
              display: "flex",
              fontSize: 112,
              fontWeight: 900,
              letterSpacing: -4,
              lineHeight: 1,
              marginLeft: 8,
            }}
          >
            <span>SPLIT</span>
            <span style={{ color: ACCENT, margin: "0 24px" }}>/</span>
            <span>STEAL</span>
          </div>
        </div>

        <div style={{ display: "flex", fontSize: 64, fontWeight: 700 }}>
          Who does the dishes?
        </div>

        <div style={{ display: "flex", gap: 28 }}>
          <div style={{ ...pill, background: ACCENT, color: "#1a2411" }}>
            CHIP IN
          </div>
          <div style={{ ...pill, background: STEAL, color: "#281b3b" }}>
            BAIL
          </div>
        </div>

        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            borderTop: `2px solid ${BORDER}`,
            paddingTop: 20,
            fontSize: 28,
            color: MUTED,
          }}
        >
          <span>builderday-nyc.vercel.app</span>
          <span>The loser does the chore.</span>
        </div>
      </div>
    ),
    size,
  );
}
