"use client";

import { useEffect, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { supabase } from "@/lib/supabase";

const BUILDER_DAY_URL = "https://builderday-nyc.vercel.app";

export default function Home() {
  const [mounted, setMounted] = useState(false);
  const [status, setStatus] = useState(
    supabase ? "Signing in…" : "Waiting for configuration…",
  );
  const signInRequest = useRef<Promise<boolean> | null>(null);

  useEffect(() => {
    setMounted(true);

    if (!supabase) {
      return;
    }

    let active = true;

    // Reuse the request if development Strict Mode reruns this effect.
    if (!signInRequest.current) {
      signInRequest.current = supabase.auth
        .signInAnonymously()
        .then(({ data, error }) => !error && Boolean(data.session))
        .catch(() => false);
    }

    void signInRequest.current.then((signedIn) => {
      if (active) {
        setStatus(signedIn ? "Signed in" : "Waiting to sign in…");
      }
    });

    return () => {
      active = false;
    };
  }, []);

  return (
    <main className="phone-shell">
      <h1 className="phone-title">Builder Day · NYC</h1>

      <p
        className={`auth-status${status === "Signed in" ? " auth-status--signed-in" : ""}`}
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {status}
      </p>

      <figure className="qr-section">
        <div className="qr-square">
          {mounted && (
            <QRCodeSVG
              value={BUILDER_DAY_URL}
              size={240}
              level="M"
              marginSize={4}
              bgColor="#FFFFFF"
              fgColor="#000000"
              title="QR code for https://builderday-nyc.vercel.app"
            />
          )}
        </div>
        <figcaption className="qr-caption">
          Scan to open Builder Day
        </figcaption>
      </figure>
    </main>
  );
}
