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

type MatchRow = {
  id: number;
  p1: string;
  p2: string;
  p1_move: "split" | "steal" | null;
  p2_move: "split" | "steal" | null;
  resolved_at: string | null;
};
type TickerLine = { id: number; text: string; kind: "split" | "steal" | "both" };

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
      : [b, m.p2_move as "split" | "steal", a];
    return { id: m.id, kind: "both", text: `${mover} ${move}, ${frozen} froze on ${chore}.` };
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

export default function ScreenPage() {
  const [trust, setTrust] = useState<number | null>(null);
  const [leaders, setLeaders] = useState<LeaderRow[]>([]);
  const [ticker, setTicker] = useState<TickerLine[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const inFlight = useRef(false);

  const refresh = useCallback(async () => {
    if (!supabase || inFlight.current) return;
    inFlight.current = true;
    const errs: string[] = [];
    try {
      const [trustRes, lbRes, matchRes] = await Promise.all([
        supabase.from("trust_meter").select("moves_60s, split_pct").maybeSingle(),
        supabase.from("leaderboard").select("id, handle, score, games, heat").limit(10),
        supabase
          .from("matches")
          .select("id, p1, p2, p1_move, p2_move, resolved_at")
          .eq("status", "done")
          .order("resolved_at", { ascending: false })
          .limit(24),
      ]);

      if (trustRes.error) errs.push(`trust_meter: ${trustRes.error.message}`);
      else setTrust((trustRes.data?.split_pct as number | null) ?? null);

      if (lbRes.error) errs.push(`leaderboard: ${lbRes.error.message}`);
      else setLeaders((lbRes.data ?? []) as LeaderRow[]);

      if (matchRes.error) {
        errs.push(`matches: ${matchRes.error.message}`);
      } else {
        const rows = (matchRes.data ?? []) as MatchRow[];
        const ids = Array.from(new Set(rows.flatMap((r) => [r.p1, r.p2])));
        const names = new Map<string, string>();
        if (ids.length) {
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
        setTicker(lines);
      }
    } catch (e) {
      errs.push(e instanceof Error ? e.message : String(e));
    } finally {
      inFlight.current = false;
      setErrors(errs);
    }
  }, []);

  useEffect(() => {
    if (!supabase) return;
    const client = supabase;
    let debounce: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      if (debounce) clearTimeout(debounce);
      debounce = setTimeout(() => void refresh(), 300);
    };

    void refresh();
    const poll = setInterval(() => void refresh(), 5000);
    const channel = client
      .channel("screen-matches")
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
  }, [refresh]);

  // Personal heat streak (1..5). Highest heat wins; ties keep leaderboard order.
  const hottest = leaders.reduce<LeaderRow | null>(
    (best, p) => (heatOf(p) > (best ? heatOf(best) : 1) ? p : best),
    null,
  );

  return (
    <main className={styles.screen}>
      <section className={styles.left}>
        <div className={styles.qrBox}>
          <QRCodeSVG value={PLAY_URL} size={512} className={styles.qr} />
        </div>
        <div className={styles.scan}>Scan to play</div>
        <h1 className={styles.title}>Split or Steal</h1>
        <div className={styles.tagline}>Who does the dishes?</div>
      </section>

      <section className={styles.center}>
        <div className={styles.label}>Trust in NYC</div>
        <div className={styles.trust}>{trust === null ? "—" : `${trust}%`}</div>
        <div className={styles.sub}>split in the last 60 seconds</div>
        <div className={styles.streakLabel}>Hottest streak</div>
        <div className={styles.heat}>
          {hottest ? `@${hottest.handle} x${heatOf(hottest)}` : "No streaks yet"}
        </div>
      </section>

      <section className={styles.right}>
        <div className={styles.label}>Leaderboard</div>
        <ol className={styles.board}>
          {leaders.slice(0, 10).map((p, i) => (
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
          <div className={styles.empty}>No matches yet. Scan the code to start.</div>
        ) : (
          <ul className={styles.lines}>
            {ticker.map((t) => (
              <li key={t.id} className={styles[t.kind]}>
                {t.text}
              </li>
            ))}
          </ul>
        )}
        {errors.length > 0 && <div className={styles.error}>{errors.join(" · ")}</div>}
      </footer>
    </main>
  );
}
