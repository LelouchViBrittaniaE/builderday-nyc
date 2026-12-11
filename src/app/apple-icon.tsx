import { ImageResponse } from "next/og";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

// Same split-coin mark as src/app/icon.svg, on the icon's own background.
// Full-bleed square: iOS applies its own rounded mask.
const COIN = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><clipPath id="l"><polygon points="0,0 38,0 26,64 0,64"/></clipPath><clipPath id="r"><polygon points="42,0 64,0 64,64 30,64"/></clipPath></defs><circle cx="32" cy="32" r="21" fill="#d9ef9d" clip-path="url(#l)"/><circle cx="32" cy="32" r="21" fill="#ff8a6b" clip-path="url(#r)"/></svg>`;

export default function AppleIcon() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#0e0f10",
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={`data:image/svg+xml;utf8,${encodeURIComponent(COIN)}`}
          width={180}
          height={180}
          alt=""
        />
      </div>
    ),
    size,
  );
}
