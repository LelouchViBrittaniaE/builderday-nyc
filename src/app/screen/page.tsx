"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { supabase } from "@/lib/supabase";
import styles from "./screen.module.css";

const PLAY_URL = "https://builderday-nyc.vercel.app";
const HOUSE_ID = "00000000-0000-0000-0000-000000000001";
// Must match the phone client: chore = CHORES[match.id % 6].
const CHORES = [
  "the dishes",
  "the trash",
  "the laundry",
  "the bathroom",
  "the vacuuming",
  "the litter box",
];

type LeaderRow = {
  id: string;
  handle: string;
  score: number;
  games: number;
  heat: number | null;
};
const heatOf = (p: LeaderRow) => {
  const h = Number(p.heat);
  return Number.isFinite(h) && h > 1 ? Math.floor(h) : 1;
};

type Move = "split" | "steal";
type MatchRow = {
  id: number;
  p1: string;
  p2: string;
  p1_move: Move | null;
  p2_move: Move | null;
  resolved_at: string | null;
};
type TickerLine = { id: number; text: string; kind: "split" | "steal" | "both" };

type RoomInfo = { id: string; code: string; name: string | null; is_private: boolean };
// city: no ?code. room: ?code given. pending: before the URL has been read on the client.
type Mode = { kind: "pending" } | { kind: "city" } | { kind: "room"; code: string };
// ok: room data readable. private: private room, this browser is not a member.
type RoomState = "loading" | "unknown" | "private" | "ok";

// Database stores split/steal; the app says CHIP IN / BAIL.
const moveVerb = (m: Move) => (m === "split" ? "chipped in" : "bailed");

function tickerLine(m: MatchRow, names: Map<string, string>): TickerLine | null {
  if (!m.p1_move && !m.p2_move) return null;
  const name = (id: string) =>
    id === HOUSE_ID ? "The House" : `@${names.get(id) ?? "someone"}`;
  const a = name(m.p1);
  const b = name(m.p2);
  const chore = CHORES[Number(m.id) % 6];
  // No-show: one move is NULL on a done match. Show that player as frozen.
  if (!m.p1_move || !m.p2_move) {
    const [mover, move, frozen] = m.p1_move
      ? [a, m.p1_move, b]
      : [b, m.p2_move as Move, a];
    return {
      id: m.id,
      kind: "both",
      text: `${mover} ${moveVerb(move)}, ${frozen} froze on ${chore}.`,
    };
  }
  if (m.p1_move === "split" && m.p2_move === "split") {
    return { id: m.id, kind: "split", text: `${a} and ${b} share ${chore}.` };
  }
  if (m.p1_move === "steal" && m.p2_move === "steal") {
    return { id: m.id, kind: "both", text: `Nobody did ${chore}. The pile grows.` };
  }
  const [stealer, victim] = m.p1_move === "steal" ? [a, b] : [b, a];
  return { id: m.id, kind: "steal", text: `${stealer} stuck ${victim} with ${chore}.` };
}

// Turn the newest finished matches into ticker sentences (names looked up in players).
async function buildTicker(rows: MatchRow[], errs: string[]): Promise<TickerLine[]> {
  const names = new Map<string, string>();
  const ids = Array.from(new Set(rows.flatMap((r) => [r.p1, r.p2])));
  if (supabase && ids.length) {
    const pRes = await supabase.from("players").select("id, handle").in("id", ids);
    if (pRes.error) errs.push(`players: ${pRes.error.message}`);
    for (const p of (pRes.data ?? []) as { id: string; handle: string }[]) {
      names.set(p.id, p.handle);
    }
  }
  const lines: TickerLine[] = [];
  for (const r of rows) {
    const l = tickerLine(r, names);
    if (l) lines.push(l);
    if (lines.length >= 8) break;
  }
  return lines;
}

const MATCH_COLS = "id, p1, p2, p1_move, p2_move, resolved_at";

export default function ScreenPage() {
  const [mode, setMode] = useState<Mode>({ kind: "pending" });
  const [room, setRoom] = useState<RoomInfo | null>(null);
  const [roomState, setRoomState] = useState<RoomState>("loading");
  const [trust, setTrust] = useState<number | null>(null);
  const [leaders, setLeaders] = useState<LeaderRow[]>([]);
  const [ticker, setTicker] = useState<TickerLine[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const inFlight = useRef(false);
  const roomIdRef = useRef<string | null>(null);

  // Read ?code once on the client (same approach as /rooms: URLSearchParams on window).
  useEffect(() => {
    const raw = new URLSearchParams(window.location.search).get("code");
    if (raw === null || raw.trim() === "") setMode({ kind: "city" });
    else setMode({ kind: "room", code: raw.trim().toUpperCase().slice(0, 12) });
  }, []);

  const refreshCity = useCallback(async (errs: string[]) => {
    if (!supabase) return;
    const [trustRes, lbRes, matchRes] = await Promise.all([
      supabase.from("trust_meter").select("moves_60s, split_pct").maybeSingle(),
      supabase.from("leaderboard").select("id, handle, score, games, heat").limit(10),
      supabase
        .from("matches")
        .select(MATCH_COLS)
        .eq("status", "done")
        .order("resolved_at", { ascending: false })
        .limit(24),
    ]);

    if (trustRes.error) errs.push(`trust_meter: ${trustRes.error.message}`);
    else setTrust((trustRes.data?.split_pct as number | null) ?? null);

    if (lbRes.error) errs.push(`leaderboard: ${lbRes.error.message}`);
    else setLeaders((lbRes.data ?? []) as LeaderRow[]);

    if (matchRes.error) errs.push(`matches: ${matchRes.error.message}`);
    else setTicker(await buildTicker((matchRes.data ?? []) as MatchRow[], errs));
  }, []);

  const refreshRoom = useCallback(async (code: string, errs: string[]) => {
    if (!supabase) return;
    // Room codes are exactly 4 letters (rooms.code check constraint).
    if (!/^[A-Z]{4}$/.test(code)) {
      roomIdRef.current = null;
      setRoom(null);
      setRoomState("unknown");
      return;
    }
    // Look the room up by code in open_rooms, as /rooms does.
    const found = await supabase
      .from("open_rooms")
      .select("id, code, name, is_private")
      .eq("code", code)
      .maybeSingle();
    if (found.error) {
      errs.push(`open_rooms: ${found.error.message}`);
      return;
    }
    if (!found.data) {
      roomIdRef.current = null;
      setRoom(null);
      setRoomState("unknown");
      return;
    }
    const r = found.data as RoomInfo;
    roomIdRef.current = r.id;
    setRoom(r);

    const since = new Date(Date.now() - 60_000).toISOString();
    const [memberRes, lbRes, matchRes, trustRes] = await Promise.all([
      // RLS: room_members rows are readable only by members of a private room. A room always
      // has its creator as a member, so zero rows on a private room = this browser is not in it.
      supabase.from("room_members").select("player_id").eq("room_id", r.id).limit(1),
      supabase
        .from("room_leaderboard")
        .select("player_id, handle, score, games")
        .eq("room_id", r.id)
        .order("score", { ascending: false })
        .limit(8),
      supabase
        .from("matches")
        .select(MATCH_COLS)
        .eq("room_id", r.id)
        .eq("status", "done")
        .order("resolved_at", { ascending: false })
        .limit(24),
      supabase
        .from("matches")
        .select("p1_move, p2_move")
        .eq("room_id", r.id)
        .eq("status", "done")
        .gt("resolved_at", since)
        .limit(500),
    ]);

    if (memberRes.error) errs.push(`room_members: ${memberRes.error.message}`);
    const locked = r.is_private && !memberRes.error && (memberRes.data ?? []).length === 0;
    if (locked) {
      setLeaders([]);
      setTicker([]);
      setTrust(null);
      setRoomState("private");
      return;
    }

    if (lbRes.error) errs.push(`room_leaderboard: ${lbRes.error.message}`);
    else
      setLeaders(
        ((lbRes.data ?? []) as { player_id: string; handle: string; score: number; games: number }[]).map(
          (p) => ({ id: p.player_id, handle: p.handle, score: p.score, games: p.games, heat: null }),
        ),
      );

    if (matchRes.error) errs.push(`matches: ${matchRes.error.message}`);
    else setTicker(await buildTicker((matchRes.data ?? []) as MatchRow[], errs));

    // Same rule as the trust_meter view, limited to this room: share of moves (both seats,
    // no-shows count as not chipping in) that were CHIP IN in the last 60 seconds.
    if (trustRes.error) errs.push(`trust: ${trustRes.error.message}`);
    else {
      const moves = ((trustRes.data ?? []) as { p1_move: Move | null; p2_move: Move | null }[]).flatMap(
        (m) => [m.p1_move, m.p2_move],
      );
      setTrust(
        moves.length === 0
          ? null
          : Math.round((100 * moves.filter((m) => m === "split").length) / moves.length),
      );
    }
    setRoomState("ok");
  }, []);

  const refresh = useCallback(async () => {
    if (!supabase || inFlight.current || mode.kind === "pending") return;
    inFlight.current = true;
    const errs: string[] = [];
    try {
      if (mode.kind === "room") await refreshRoom(mode.code, errs);
      else await refreshCity(errs);
    } catch (e) {
      errs.push(e instanceof Error ? e.message : String(e));
    } finally {
      inFlight.current = false;
      setErrors(errs);
    }
  }, [mode, refreshCity, refreshRoom]);

  useEffect(() => {
    if (!supabase || mode.kind === "pending") return;
    const client = supabase;
    let debounce: ReturnType<typeof setTimeout> | null = null;
    const schedule = (payload: { new?: Record<string, unknown> }) => {
      // Room mode: only react to this room's matches.
      if (mode.kind === "room") {
        const rid = payload.new?.room_id;
        if (!roomIdRef.current || rid !== roomIdRef.current) return;
      }
      if (debounce) clearTimeout(debounce);
      debounce = setTimeout(() => void refresh(), 300);
    };

    void refresh();
    const poll = setInterval(() => void refresh(), 5000);
    const channel = client
      .channel(mode.kind === "room" ? `screen-room-${mode.code}` : "screen-matches")
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "matches" },
        schedule,
      )
      .subscribe();

    return () => {
      clearInterval(poll);
      if (debounce) clearTimeout(debounce);
      void client.removeChannel(channel);
    };
  }, [mode, refresh]);

  // Personal heat streak (1..5). Highest heat wins; ties keep leaderboard order.
  const hottest = leaders.reduce<LeaderRow | null>(
    (best, p) => (heatOf(p) > (best ? heatOf(best) : 1) ? p : best),
    null,
  );

  const errorLine =
    errors.length > 0 ? <div className={styles.error}>{errors.join(" · ")}</div> : null;

  if (mode.kind === "pending") return <main className={styles.screen} />;

  const isRoom = mode.kind === "room";
  const code = isRoom ? mode.code : "";

  // ----- Room mode: notices (unknown code, private room, still looking up) -----
  if (isRoom && roomState !== "ok") {
    const joinUrl = `${PLAY_URL}/rooms?code=${encodeURIComponent(code)}`;
    return (
      <main className={`${styles.screen} ${styles.notice}`}>
        {roomState === "unknown" ? (
          <>
            <h1 className={styles.title}>Split or Steal</h1>
            <p className={styles.noticeLine}>No game with code {code}.</p>
            <a className={styles.cityLink} href="/screen">
              Show the city screen
            </a>
          </>
        ) : (
          <>
            <h1 className={styles.roomTitle}>ROOM {code}</h1>
            {room?.name && <div className={styles.roomName}>{room.name}</div>}
            <p className={styles.noticeLine}>
              {roomState === "private"
                ? `Private game. Open this screen in a browser that has joined ${code}.`
                : !supabase
                  ? "Waiting for configuration…"
                  : `Looking up ${code}…`}
            </p>
            {roomState === "private" && (
              <>
                <div className={styles.qrBox}>
                  <QRCodeSVG value={joinUrl} size={512} className={styles.qrSmall} />
                </div>
                <div className={styles.scan}>Scan to join {code}</div>
              </>
            )}
          </>
        )}
        {errorLine}
      </main>
    );
  }

  const qrValue = isRoom ? `${PLAY_URL}/rooms?code=${encodeURIComponent(code)}` : PLAY_URL;

  return (
    <main className={styles.screen}>
      <section className={styles.left}>
        {isRoom && (
          <>
            <h1 className={styles.roomTitle}>ROOM {code}</h1>
            {room?.name && <div className={styles.roomName}>{room.name}</div>}
          </>
        )}
        <div className={styles.qrBox}>
          <QRCodeSVG value={qrValue} size={512} className={isRoom ? styles.qrSmall : styles.qr} />
        </div>
        <div className={styles.scan}>{isRoom ? `Scan to join ${code}` : "Scan to play"}</div>
        {!isRoom && (
          <>
            <h1 className={styles.title}>Split or Steal</h1>
            <div className={styles.tagline}>Who does the dishes?</div>
          </>
        )}
      </section>

      <section className={styles.center}>
        <div className={styles.label}>{isRoom ? "Trust in this game" : "Trust in NYC"}</div>
        {trust === null ? (
          <div className={styles.trustEmpty}>No rounds in the last minute</div>
        ) : (
          <div className={styles.trust}>{`${trust}%`}</div>
        )}
        <div className={styles.sub}>chipped in, last 60 seconds</div>
        {/* Heat is a player's city-wide streak, not per room: hidden in room mode. */}
        {!isRoom && (
          <>
            <div className={styles.streakLabel}>Hottest streak</div>
            <div className={styles.heat}>
              {hottest ? `@${hottest.handle} x${heatOf(hottest)}` : "No streaks yet"}
            </div>
          </>
        )}
      </section>

      <section className={styles.right}>
        <div className={styles.label}>{isRoom ? `ROOM ${code}` : "Leaderboard"}</div>
        <ol className={styles.board}>
          {leaders.slice(0, isRoom ? 8 : 10).map((p, i) => (
            <li key={p.id} className={styles.row}>
              <span className={styles.rank}>{i + 1}</span>
              <span className={styles.handle}>@{p.handle}</span>
              <span className={styles.score}>
                {heatOf(p) > 1 && <span className={styles.badge}>x{heatOf(p)}</span>}
                {p.score}
              </span>
            </li>
          ))}
          {leaders.length === 0 && <li className={styles.empty}>No scores yet</li>}
        </ol>
      </section>

      <footer className={styles.ticker}>
        {!supabase ? (
          <div className={styles.empty}>Waiting for configuration…</div>
        ) : ticker.length === 0 ? (
          <div className={styles.empty}>No rounds yet. Scan the code to start.</div>
        ) : (
          <ul className={styles.lines}>
            {ticker.map((t) => (
              <li key={t.id} className={styles[t.kind]}>
                {t.text}
              </li>
            ))}
          </ul>
        )}
        {errorLine}
      </footer>
    </main>
  );
}
