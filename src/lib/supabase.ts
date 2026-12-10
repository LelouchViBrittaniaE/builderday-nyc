import { createClient, SupabaseClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

export const supabaseConfigured = Boolean(url && key);

// /phone shows the game in two iframes with ?seat=1 / ?seat=2. Give each seat its own
// auth storage key so the two frames are two different anonymous players.
// Without ?seat the default Supabase storage key is used (normal phones are unchanged).
function seatStorageKey(): string | undefined {
  if (typeof window === "undefined") return undefined;
  const seat = new URLSearchParams(window.location.search).get("seat");
  return seat && /^[0-9]{1,2}$/.test(seat) ? `sb-splitsteal-seat-${seat}` : undefined;
}

const storageKey = seatStorageKey();

export const supabase: SupabaseClient | null = supabaseConfigured
  ? createClient(url!, key!, {
      realtime: { params: { eventsPerSecond: 20 } },
      auth: storageKey ? { storageKey } : undefined,
    })
  : null;
