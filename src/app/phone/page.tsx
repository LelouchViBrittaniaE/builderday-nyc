"use client";

import { useState } from "react";

// Phone preview: the live game inside iPhone-sized frames (390x844 CSS px).
// Two frames = two separate players on one laptop/projector.
// Each iframe gets its own ?seat= so it is a distinct page load; note that both
// share the browser's storage, so for two real players use two browsers/devices
// or keep "1 phone" mode.

const W = 390;
const H = 844;
const STATUS = 54; // iPhone status bar + notch area

function Phone({ src, label }: { src: string; label: string }) {
  return (
    <figure style={{ margin: 0, display: "flex", flexDirection: "column", alignItems: "center", gap: 12 }}>
      <div
        style={{
          width: W + 24,
          height: H + 24,
          padding: 12,
          borderRadius: 64,
          background: "linear-gradient(145deg, #2b2b2e, #0d0d0f)",
          boxShadow: "0 0 0 2px #3a3a3e, 0 30px 80px rgba(0,0,0,0.55)",
          position: "relative",
        }}
      >
        <div
          aria-hidden
          style={{
            position: "absolute",
            top: 22,
            left: "50%",
            transform: "translateX(-50%)",
            width: 124,
            height: 36,
            borderRadius: 20,
            background: "#000",
            zIndex: 2,
          }}
        />
        <div style={{ width: W, height: H, borderRadius: 52, overflow: "hidden", background: "#000", display: "flex", flexDirection: "column" }}>
          {/* Status bar: on a real iPhone the page starts below it. */}
          <div
            aria-hidden
            style={{
              height: STATUS,
              flex: "0 0 auto",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "8px 34px 0",
              fontSize: 15,
              fontWeight: 600,
              color: "#fff",
            }}
          >
            <span>7:05</span>
            <span style={{ letterSpacing: 2, fontSize: 12 }}>▂▄▆ ◉ ▭</span>
          </div>
          <iframe
            src={src}
            title={label}
            width={W}
            height={H - STATUS}
            style={{ border: 0, background: "#000", display: "block", flex: "1 1 auto" }}
          />
        </div>
      </div>
      <figcaption style={{ color: "#a1a1aa", fontSize: 14, fontFamily: "system-ui, sans-serif" }}>{label}</figcaption>
    </figure>
  );
}

export default function PhonePreview() {
  const [count, setCount] = useState<1 | 2>(1);
  const [scale, setScale] = useState(0.8);

  return (
    <main
      style={{
        minHeight: "100vh",
        background: "radial-gradient(circle at 50% 0%, #1f1f24, #050506 70%)",
        color: "#fff",
        fontFamily: "system-ui, sans-serif",
        padding: "24px 16px 48px",
        overflowX: "hidden",
      }}
    >
      <header style={{ display: "flex", gap: 12, alignItems: "center", justifyContent: "center", flexWrap: "wrap", marginBottom: 16 }}>
        <strong style={{ fontSize: 18 }}>Split or Steal: NYC · phone preview</strong>
        <button onClick={() => setCount(count === 1 ? 2 : 1)} style={btn}>
          {count === 1 ? "Show 2 phones" : "Show 1 phone"}
        </button>
        <label style={{ fontSize: 14, color: "#a1a1aa", display: "flex", gap: 8, alignItems: "center" }}>
          size
          <input type="range" min={0.4} max={1} step={0.05} value={scale} onChange={(e) => setScale(Number(e.target.value))} />
        </label>
      </header>
      <div
        style={{
          display: "flex",
          gap: 48,
          justifyContent: "center",
          transform: `scale(${scale})`,
          transformOrigin: "top center",
          height: (H + 60) * scale,
        }}
      >
        <Phone src="/?seat=1" label="Player 1" />
        {count === 2 && <Phone src="/?seat=2" label="Player 2" />}
      </div>
    </main>
  );
}

const btn: React.CSSProperties = {
  background: "#27272a",
  color: "#fff",
  border: "1px solid #3f3f46",
  borderRadius: 999,
  padding: "6px 14px",
  fontSize: 14,
  cursor: "pointer",
};
