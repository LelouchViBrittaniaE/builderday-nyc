"use client";

import { useEffect, useState } from "react";
import { supabase, supabaseConfigured } from "@/lib/supabase";

export default function Home() {
  const [here, setHere] = useState(0);
  const [status, setStatus] = useState("connecting");

  useEffect(() => {
    if (!supabase) {
      setStatus("supabase not configured");
      return;
    }
    const me = crypto.randomUUID();
    const channel = supabase.channel("room:nyc", { config: { presence: { key: me } } });
    channel
      .on("presence", { event: "sync" }, () => {
        setHere(Object.keys(channel.presenceState()).length);
      })
      .subscribe(async (s) => {
        setStatus(s.toLowerCase());
        if (s === "SUBSCRIBED") await channel.track({ at: Date.now() });
      });
    return () => {
      supabase?.removeChannel(channel);
    };
  }, []);

  return (
    <main className="min-h-screen flex flex-col items-center justify-center gap-6 bg-neutral-950 text-white p-6 text-center">
      <p className="text-sm uppercase tracking-widest text-emerald-400">Builder Day · NYC</p>
      <h1 className="text-5xl font-bold">{here}</h1>
      <p className="text-neutral-300">builders here right now</p>
      <p className="text-xs text-neutral-500">
        realtime: {status} {supabaseConfigured ? "" : "(add env vars)"}
      </p>
    </main>
  );
}
