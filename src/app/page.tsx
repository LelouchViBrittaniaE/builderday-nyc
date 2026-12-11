"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { QRCodeSVG } from "qrcode.react";
import { supabase } from "@/lib/supabase";

const BUILDER_DAY_URL = "https://builderday-nyc.vercel.app";
const HANDLE_WORDS = [
  "pigeon", "bagel", "otter", "taxi", "metro", "pretzel", "ferry",
  "stoop", "bodega", "knight", "harbor", "lantern", "sparrow", "comet",
];

function randomHandle(): string {
  const word = HANDLE_WORDS[Math.floor(Math.random() * HANDLE_WORDS.length)];
  return `${word}${Math.floor(Math.random() * 90) + 10}`;
}
const CHORES = [
  "the dishes",
  "the trash",
  "the laundry",
  "the bathroom",
  "the vacuuming",
  "the litter box",
];

type Row = Record<string, unknown>;
type Move = "split" | "steal";
type Phase = "entry" | "waiting" | "match";
type Reputation = {
  handle: string;
  last5: string;
  heat: number;
  score: number;
};

const EMPTY_REPUTATION: Reputation = {
  handle: "",
  last5: "",
  heat: 1,
  score: 0,
};

function text(row: Row | null, keys: string[]): string {
  for (const key of keys) {
    const value = row?.[key];
    if (typeof value === "string" || typeof value === "number") {
      return String(value);
    }
  }
  return "";
}

function record(value: unknown): Row | null {
  const item = Array.isArray(value) ? value[0] : value;
  return item && typeof item === "object" ? (item as Row) : null;
}

function matchIdFrom(value: unknown): string | null {
  if (typeof value === "number" || typeof value === "string") {
    return String(value);
  }
  const row = record(value);
  return row ? text(row, ["match_id", "id", "mid"]) || null : null;
}

function playerId(row: Row | null, side: 1 | 2): string {
  return text(
    row,
    side === 1
      ? [
          "player1_id",
          "player1",
          "p1_id",
          "p1",
          "player_a_id",
          "player_a",
          "a_id",
          "a",
        ]
      : [
          "player2_id",
          "player2",
          "p2_id",
          "p2",
          "player_b_id",
          "player_b",
          "b_id",
          "b",
        ],
  );
}

function playerHandle(row: Row | null, side: 1 | 2): string {
  return text(
    row,
    side === 1
      ? ["player1_handle", "p1_handle", "handle1", "handle_a", "a_handle"]
      : ["player2_handle", "p2_handle", "handle2", "handle_b", "b_handle"],
  );
}

function playerMove(row: Row | null, side: 1 | 2): Move | null {
  const value = text(
    row,
    side === 1
      ? [
          "player1_move",
          "p1_move",
          "move_p1",
          "move1",
          "move_1",
          "move_a",
          "a_move",
        ]
      : [
          "player2_move",
          "p2_move",
          "move_p2",
          "move2",
          "move_2",
          "move_b",
          "b_move",
        ],
  );
  return value === "split" || value === "steal" ? value : null;
}

function numericHeat(row: Row | null): number | null {
  const heat = row?.heat;
  return typeof heat === "number" && Number.isFinite(heat) ? heat : null;
}

function atHandle(handle: string): string {
  return `@${handle.replace(/^@+/, "")}`;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (error && typeof error === "object" && "message" in error) {
    return String(error.message);
  }
  return "Something went wrong. Please try again.";
}

async function loadReputation(id: string): Promise<Reputation> {
  const client = supabase;
  if (!client || !id) return { ...EMPTY_REPUTATION };

  let row: Row | null = null;

  try {
    const result = await client
      .from("reputation")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    if (!result.error) row = record(result.data);
  } catch {
    // A new player or unavailable view has no visible history.
  }

  let heat = numericHeat(row);
  if (heat === null) {
    try {
      const result = await client
        .from("players")
        .select("heat")
        .eq("id", id)
        .maybeSingle();
      if (!result.error) heat = numericHeat(record(result.data));
    } catch {
      // Older schemas may not have a personal heat column.
    }
  }

  const score = row?.score;
  return {
    handle: text(row, ["handle"]),
    last5: text(row, ["last5"]),
    heat: heat ?? 1,
    score: typeof score === "number" && Number.isFinite(score) ? score : 0,
  };
}

async function fetchMatch(id: string): Promise<Row | null> {
  if (!supabase) return null;
  const { data, error } = await supabase
    .from("matches")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  return record(data);
}

function History({ last5 }: { last5: string }) {
  return (
    <div className="history">
      <div
        className="history-dots"
        role="img"
        aria-label={
          last5
            ? `Recent moves: ${last5
                .slice(0, 5)
                .split("")
                .map((move) => (move === "S" ? "split" : "steal"))
                .join(", ")}`
            : "No history"
        }
      >
        {Array.from({ length: 5 }, (_, index) => (
          <span
            key={index}
            className={`history-dot ${
              last5[index] === "S"
                ? "history-dot--split"
                : last5[index] === "X"
                  ? "history-dot--steal"
                  : "history-dot--missing"
            }`}
          />
        ))}
      </div>
      <span className="history-label">{last5 ? "LAST 5" : "NO HISTORY"}</span>
    </div>
  );
}

function PlayerCard({
  label,
  handle,
  reputation,
}: {
  label: string;
  handle: string;
  reputation: Reputation;
}) {
  return (
    <div className="player-card">
      <div className="player-topline">
        <span className="eyebrow">{label}</span>
        <span className="heat">HEAT x{reputation.heat}</span>
      </div>
      <strong className="player-handle">{atHandle(handle)}</strong>
      <History last5={reputation.last5} />
    </div>
  );
}

export default function Home() {
  const [phase, setPhase] = useState<Phase>("entry");
  const [userId, setUserId] = useState("");
  const [handle, setHandle] = useState("");
  const [savedHandle, setSavedHandle] = useState("");
  const [homeStats, setHomeStats] = useState<{ score: number; heat: number } | null>(
    null,
  );
  const [roomLink, setRoomLink] = useState<{ id: string; code: string } | null>(null);
  const [infoOpen, setInfoOpen] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);
  const [scoresOpen, setScoresOpen] = useState(false);
  const [wantHouse, setWantHouse] = useState(false);
  // True once the stored round (if any) has been checked, so a room link never
  // joins the queue before we know whether a finished round should be shown.
  const [booted, setBooted] = useState(false);
  const [copied, setCopied] = useState(false);
  const [authStatus, setAuthStatus] = useState(
    supabase ? "Signing in…" : "Waiting for configuration",
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [matchId, setMatchId] = useState<string | null>(null);
  const [match, setMatch] = useState<Row | null>(null);
  const [selected, setSelected] = useState<Move | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [reputations, setReputations] = useState<{
    me: Reputation;
    opponent: Reputation;
  } | null>(null);
  const [now, setNow] = useState(0);
  const [fallbackDeadline, setFallbackDeadline] = useState(0);
  const [leaderboard, setLeaderboard] = useState<Row[]>([]);
  const [leaderboardStatus, setLeaderboardStatus] = useState("Loading…");

  const signInRequest = useRef<Promise<string> | null>(null);
  const submittingRef = useRef(false);
  // Read by the running queue loop; changing it must not restart the loop.
  const wantHouseRef = useRef(false);
  const houseKick = useRef<(() => void) | null>(null);

  const mySide: 1 | 2 = userId && userId === playerId(match, 2) ? 2 : 1;
  const opponentSide: 1 | 2 = mySide === 1 ? 2 : 1;
  const myId = playerId(match, mySide);
  const opponentId = playerId(match, opponentSide);
  const status = text(match, ["status"]).toLowerCase();
  const isOpen = status === "open";
  const isFinished = Boolean(match && status && !isOpen);
  const chore = match ? CHORES[Number(match.id) % 6] : CHORES[0];
  const myMove = playerMove(match, mySide) ?? selected;
  // Never read or display the opponent's choice while the match is open.
  const opponentMove = isFinished ? playerMove(match, opponentSide) : null;
  const pointsValue = match?.[mySide === 1 ? "p1_points" : "p2_points"];
  const myPoints = typeof pointsValue === "number" ? pointsValue : null;
  const myHandle =
    reputations?.me.handle || playerHandle(match, mySide) || savedHandle;
  const opponentHandle =
    reputations?.opponent.handle ||
    playerHandle(match, opponentSide) ||
    (opponentId ? "opponent" : "house");

  const deadlineValue = text(match, [
    "expires_at",
    "deadline",
    "ends_at",
    "deadline_at",
  ]);
  const parsedDeadline = deadlineValue ? Date.parse(deadlineValue) : NaN;
  const deadline = Number.isFinite(parsedDeadline)
    ? parsedDeadline
    : fallbackDeadline;
  const secondsLeft = deadline
    ? Math.max(0, Math.ceil((deadline - now) / 1000))
    : 30;

  useEffect(() => {
    const client = supabase;
    if (!client) return;

    let active = true;
    if (!signInRequest.current) {
      signInRequest.current = client.auth.getSession().then(async ({ data }) => {
        if (data.session?.user) return data.session.user.id;
        const { data: d, error: authError } = await client.auth.signInAnonymously();
        if (authError) throw authError;
        if (!d.user) throw new Error("Could not sign in.");
        return d.user.id;
      });
    }

    void signInRequest.current
      .then((id) => {
        if (!active) return;
        setUserId(id);
        setAuthStatus("Ready to play");
      })
      .catch((authError: unknown) => {
        if (!active) return;
        setAuthStatus("Unable to sign in");
        setError(errorMessage(authError));
      });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const id = params.get("room");
    if (!id) return;
    setRoomLink({ id, code: (params.get("code") || "").toUpperCase() });
  }, []);

  useEffect(() => {
    if (roomLink && booted && savedHandle && phase === "entry") setPhase("waiting");
  }, [roomLink, booted, savedHandle, phase]);

  useEffect(() => {
    const client = supabase;
    if (!client || !userId || phase !== "entry" || savedHandle) return;
    let active = true;

    void (async () => {
      const existing = await client
        .from("reputation")
        .select("handle,score,heat")
        .eq("id", userId)
        .maybeSingle();
      if (!active) return;
      const row = existing.data as
        | { handle?: string; score?: number; heat?: number }
        | null;
      if (row?.handle) {
        // Resolve the stored round BEFORE publishing the handle: a room link
        // auto-joins the queue once a handle is known, and it must never join
        // behind a round that is about to be shown.
        let resume: string | null = null;
        const stored = sessionStorage.getItem("splitsteal-match");
        if (stored) {
          let storedMatch: Row | null = null;
          try {
            storedMatch = await fetchMatch(stored);
          } catch {
            storedMatch = null;
          }
          if (!active) return;
          const mine =
            playerId(storedMatch, 1) === userId ||
            playerId(storedMatch, 2) === userId;
          // A stored round is shown only on the page it belongs to: the room in
          // the URL, or the public game when neither has a room.
          const urlRoom = new URLSearchParams(window.location.search).get("room") || "";
          const matchRoom = text(storedMatch, ["room_id"]);
          if (storedMatch && mine && matchRoom === urlRoom) {
            resume = stored;
          } else {
            sessionStorage.removeItem("splitsteal-match");
          }
        }
        setSavedHandle(row.handle);
        setHandle(row.handle);
        setHomeStats({
          score: typeof row.score === "number" ? row.score : 0,
          heat: typeof row.heat === "number" ? row.heat : 1,
        });
        if (resume) {
          setMatchId(resume);
          setPhase("match");
        }
        setBooted(true);
        return;
      }
      const h = randomHandle();
      const { error: handleError } = await client.rpc("set_handle", { h });
      if (!active) return;
      if (handleError) {
        setError(errorMessage(handleError));
        return;
      }
      setSavedHandle(h);
      setHandle(h);
      setHomeStats({ score: 0, heat: 1 });
      setBooted(true);
    })();

    return () => {
      active = false;
    };
  }, [userId, phase, savedHandle]);

  // Re-read the player's own score/heat whenever the home screen is shown again
  // (e.g. "← Home" after a round) and when the tab regains focus/visibility, so
  // the home line never shows a stale score. No polling.
  useEffect(() => {
    const client = supabase;
    if (!client || !userId || !savedHandle || phase !== "entry") return;
    let active = true;
    const refresh = async () => {
      const { data } = await client
        .from("reputation")
        .select("score,heat")
        .eq("id", userId)
        .maybeSingle();
      if (!active || !data) return;
      const row = data as { score?: number; heat?: number };
      setHomeStats({
        score: typeof row.score === "number" ? row.score : 0,
        heat: typeof row.heat === "number" ? row.heat : 1,
      });
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    void refresh();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [userId, savedHandle, phase]);

  useEffect(() => {
    const client = supabase;
    if (!client || !userId) return;
    let active = true;

    void (async () => {
      try {
        const query = roomLink
          ? client.from("room_leaderboard").select("*").eq("room_id", roomLink.id).order("score", { ascending: false }).limit(5)
          : client.from("leaderboard").select("*").limit(10);
        const { data, error: queryError } = await query;
        if (queryError) throw queryError;
        const rows = ((data ?? []) as Row[]).filter((row) => {
          if (roomLink) {
            const rid = text(row, ["room_id", "room"]);
            const code = text(row, ["code", "room_code"]).toUpperCase();
            if (rid) return rid === roomLink.id;
            if (code) return code === roomLink.code;
            return true;
          }
          return Number(row.games) > 0;
        });
        if (active) {
          setLeaderboard(rows);
          setLeaderboardStatus(rows.length ? "" : "No rounds yet. Set the tone.");
        }
      } catch {
        if (active) setLeaderboardStatus("Leaderboard unavailable");
      }
    })();

    return () => {
      active = false;
    };
  }, [userId, isFinished, roomLink]);

  useEffect(() => {
    const client = supabase;
    if (!client || phase !== "waiting") return;

    let active = true;
    let found = false;
    let inFlight = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const startedAt = Date.now();

    // A match id from the server is a real round: always switch to it, even if
    // this loop was cancelled while the call was in flight.
    const enterMatch = (id: string) => {
      found = true;
      setMatch(null);
      setSelected(null);
      setReputations(null);
      setMatchId(id);
      sessionStorage.setItem("splitsteal-match", id);
      setFallbackDeadline(Date.now() + 30000);
      setNow(Date.now());
      setError("");
      setPhase("match");
    };

    const queue = async () => {
      inFlight = true;
      try {
        const queued = roomLink
          ? await client.rpc("join_queue", { p_room: roomLink.id })
          : await client.rpc("join_queue");
        const { data, error: queueError } = queued;
        if (queueError) throw queueError;

        let id = matchIdFrom(data);
        if (id) {
          enterMatch(id);
          return;
        }
        if (!active) return;

        const askHouse = roomLink
          ? wantHouseRef.current
          : Date.now() - startedAt >= 5000;
        if (askHouse) {
          const house = roomLink
            ? await client.rpc("play_house", { p_room: roomLink.id, p_force: true })
            : await client.rpc("play_house");
          if (house.error) throw house.error;
          id = matchIdFrom(house.data);
          if (id) {
            enterMatch(id);
            return;
          }
          if (!active) return;
        }
        setError("");
      } catch (queueError: unknown) {
        const message = errorMessage(queueError);
        if (roomLink && /join the room/i.test(message)) {
          window.location.assign(`/rooms?code=${encodeURIComponent(roomLink.code)}`);
          return;
        }
        if (active) setError(message);
      } finally {
        inFlight = false;
      }

      if (active && !found) timeout = setTimeout(() => void queue(), 2000);
    };

    void queue();
    // "Play The House" asks the running loop to try now instead of restarting it.
    houseKick.current = () => {
      if (!active || found || inFlight) return;
      if (timeout) clearTimeout(timeout);
      void queue();
    };

    const leave = () => {
      if (found) return;
      void client.rpc("leave_queue").then(() => undefined, () => undefined);
    };
    window.addEventListener("pagehide", leave);

    return () => {
      active = false;
      houseKick.current = null;
      if (timeout) clearTimeout(timeout);
      window.removeEventListener("pagehide", leave);
      leave();
    };
  }, [phase, roomLink]);

  useEffect(() => {
    const client = supabase;
    if (!client || !matchId) return;
    let active = true;

    const refresh = async () => {
      try {
        const row = await fetchMatch(matchId);
        if (active && row) setMatch(row);
      } catch (matchError: unknown) {
        if (active) setError(errorMessage(matchError));
      }
    };

    const channel = client
      .channel(`match:${matchId}`)
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "matches",
          filter: `id=eq.${matchId}`,
        },
        (payload) => {
          if (active) setMatch(payload.new as Row);
        },
      )
      .subscribe((subscriptionStatus) => {
        if (subscriptionStatus === "SUBSCRIBED") void refresh();
      });

    void refresh();

    return () => {
      active = false;
      void client.removeChannel(channel);
    };
  }, [matchId]);

  useEffect(() => {
    if (!match || !userId) return;
    const p1 = playerId(match, 1);
    const p2 = playerId(match, 2);
    if ((p1 || p2) && p1 !== userId && p2 !== userId) {
      sessionStorage.removeItem("splitsteal-match");
      setMatch(null);
      setMatchId(null);
      setPhase("entry");
    }
  }, [match, userId]);

  useEffect(() => {
    if (!matchId || !myId || myId !== userId) return;
    let active = true;

    void Promise.all([
      loadReputation(myId),
      loadReputation(opponentId),
    ]).then(([me, opponent]) => {
      if (active) setReputations({ me, opponent });
    });

    return () => {
      active = false;
    };
  }, [matchId, myId, opponentId, userId, isFinished]);

  useEffect(() => {
    if (!matchId || !isOpen) return;
    setNow(Date.now());
    const interval = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(interval);
  }, [matchId, isOpen]);

  useEffect(() => {
    const client = supabase;
    if (!client || !matchId || !isOpen || secondsLeft > 0) return;

    let active = true;

    const tick = async () => {
      try {
        const { error: expireError } = await client.rpc("expire_match", {
          mid: matchId,
        });
        if (expireError) throw expireError;
        const row = await fetchMatch(matchId);
        if (active && row) setMatch(row);
      } catch (expireError: unknown) {
        if (active) setError(errorMessage(expireError));
      }
    };

    void tick();
    const interval = setInterval(() => void tick(), 2000);

    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [matchId, isOpen, secondsLeft]);

  async function playNow() {
    const client = supabase;
    const h = (savedHandle || handle).trim().replace(/^@+/, "");
    if (!client || !userId || !h || busy) return;

    setBusy(true);
    setError("");
    try {
      if (h !== savedHandle) {
        const { error: handleError } = await client.rpc("set_handle", { h });
        if (handleError) throw handleError;
        setSavedHandle(h);
      }
      setPhase("waiting");
    } catch (handleError: unknown) {
      setError(errorMessage(handleError));
    } finally {
      setBusy(false);
    }
  }

  async function submitMove(mv: Move) {
    const client = supabase;
    if (
      !client ||
      !matchId ||
      !isOpen ||
      !reputations ||
      myId !== userId ||
      myMove ||
      secondsLeft === 0 ||
      submittingRef.current
    ) {
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setError("");
    try {
      const { error: moveError } = await client.rpc("submit_move", {
        mid: matchId,
        mv,
      });
      if (moveError) throw moveError;
      setSelected(mv);
      try {
        const row = await fetchMatch(matchId);
        if (row) setMatch(row);
      } catch {
        // The realtime subscription can still deliver the committed move.
      }
    } catch (moveError: unknown) {
      setError(errorMessage(moveError));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  let resultTitle = "Round ended";
  let resultCopy = "No completed outcome was recorded.";

  if (myMove === "split" && opponentMove === "split") {
    resultTitle = "You both chipped in.";
    resultCopy = `You and ${atHandle(opponentHandle)} share ${chore}.`;
  } else if (myMove === "steal" && opponentMove === "split") {
    resultTitle = "You bailed.";
    resultCopy = `${atHandle(opponentHandle)} does ${chore}. You walk.`;
  } else if (myMove === "split" && opponentMove === "steal") {
    resultTitle = "They bailed.";
    resultCopy = `You chipped in. ${atHandle(opponentHandle)} bailed. You do ${chore}.`;
  } else if (myMove === "steal" && opponentMove === "steal") {
    resultTitle = "You both bailed.";
    resultCopy = `Nobody did ${chore}. The pile grows.`;
  } else if (isFinished && myMove && !opponentMove) {
    resultTitle = "They froze.";
    resultCopy = `${atHandle(opponentHandle)} froze. You got +${myPoints ?? 3}.`;
  } else if (isFinished && !myMove && opponentMove) {
    resultTitle = "You froze.";
    resultCopy = `You froze. ${atHandle(opponentHandle)} took the round.`;
  } else if (isFinished && !myMove && !opponentMove) {
    resultCopy = "Nobody answered in time. No points.";
  }
  const nobodyMoved = isFinished && !myMove && !opponentMove;

  const exitGame = () => {
    sessionStorage.removeItem("splitsteal-match");
    setMatchId(null);
    setMatch(null);
    setSelected(null);
    setReputations(null);
    setError("");
    setWantHouse(false);
    wantHouseRef.current = false;
    if (roomLink) {
      window.location.assign("/rooms");
      return;
    }
    setPhase("entry");
  };
  const exitButton = (
    <button type="button" className="exit-button" onClick={exitGame}>
      ← {roomLink ? "Rooms" : "Home"}
    </button>
  );

  return (
    <main className={`phone-shell${phase === "match" ? " phone-shell--match" : ""}`}>
      <header className="app-header">
        <Link className="wordmark" href="/" aria-label="Split or Steal home">
          SPLIT <span>/</span> STEAL
        </Link>
        <div className="header-tools">
          <button
            type="button"
            className="icon-button"
            aria-label="Rules"
            onClick={() => setInfoOpen(true)}
          >
            i
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label="Show QR code"
            onClick={() => setQrOpen(true)}
          >
            QR
          </button>
        </div>
      </header>

      {phase === "entry" && (
        <section className="screen entry-screen">
          <p className="intro-copy">
            A game of Split or Steal to decide who does the chores
          </p>
          <p className="intro-copy">
            {savedHandle
              ? `You are @${savedHandle} · ${homeStats?.score ?? 0} pts · HEAT x${homeStats?.heat ?? 1}`
              : authStatus}
          </p>
          <div className="home-actions">
            <button
              className="primary-button"
              type="button"
              onClick={() => void playNow()}
              disabled={!userId || !(savedHandle || handle).trim() || busy}
            >
              {busy ? "Joining…" : "Play now"}
            </button>
            <Link className="primary-button rooms-link" href="/rooms">
              Rooms
            </Link>
          </div>
        </section>
      )}

      {phase === "waiting" && (
        <section className="screen waiting-screen" aria-live="polite">
          {roomLink ? (
            <>
              <p className="eyebrow accent-text">YOUR ROOM</p>
              <h1 className="room-code">{roomLink.code || "—"}</h1>
              <p className="intro-copy">Waiting for your friend. The House stays out until you ask.</p>
              <div className="home-actions">
                <button
                  type="button"
                  className="primary-button"
                  onClick={() => {
                    const link = `${window.location.origin}/rooms?code=${encodeURIComponent(roomLink.code)}`;
                    void navigator.clipboard.writeText(link).then(() => setCopied(true));
                  }}
                >
                  {copied ? "Copied" : "Copy invite link"}
                </button>
                <button
                  type="button"
                  className="primary-button"
                  onClick={() => {
                    wantHouseRef.current = true;
                    setWantHouse(true);
                    houseKick.current?.();
                  }}
                  disabled={wantHouse}
                >
                  {wantHouse ? "Calling The House…" : "Play The House while I wait"}
                </button>
              </div>
              {exitButton}
            </>
          ) : (
            <>
              <p className="eyebrow accent-text">YOU’RE IN THE QUEUE</p>
              <div className="waiting-mark" aria-hidden="true">
                <span>S</span>
                <span>X</span>
              </div>
              <h1>Finding your other half.</h1>
              <p className="intro-copy">
                Another New Yorker. One shared chore.
                <br />
                The house steps in if nobody’s around.
              </p>
              <div className="waiting-status">
                <span className="pulse-dot" />
                Looking for an opponent…
              </div>
              {exitButton}
            </>
          )}
        </section>
      )}

      {phase === "match" && !match && (
        <section className="screen waiting-screen" role="status">
          <p className="eyebrow accent-text">PAIRED UP</p>
          <h1>Setting the table…</h1>
          {savedHandle && <p className="intro-copy">You are @{savedHandle}</p>}
        </section>
      )}

      {phase === "match" && match && (
        <section className="screen match-screen">
          <div className="round-heading">
            <span className="eyebrow">
              {isFinished ? "THE VERDICT" : "YOUR MOVE"}
            </span>
            {!isFinished && (
              <span
                className={`timer${secondsLeft <= 5 ? " timer--urgent" : ""}`}
                role="timer"
                aria-label={`${secondsLeft} seconds remaining`}
              >
                {String(secondsLeft).padStart(2, "0")}s
              </span>
            )}
          </div>
          {roomLink && (
            <p className="room-chip">
              Room {roomLink.code || "—"} · <Link href="/rooms">Rooms</Link>
            </p>
          )}

          <p className="intro-copy">
            @{myHandle.replace(/^@+/, "")} · {reputations?.me.score ?? homeStats?.score ?? 0} pts · HEAT x{reputations?.me.heat ?? homeStats?.heat ?? 1}
          </p>
          {!isFinished && (
            <p className="fine-print payout-print">
              {/house/i.test(opponentHandle)
                ? "The House pays 1× and does not change your heat."
                : "Both chip in pays 3× your heat and raises it. Bail on a chip-in pays 5× and resets it. Both bail pays 1×."}
            </p>
          )}

          {isFinished ? (
            <>
              <h1 className="result-title">{resultTitle}</h1>
              <div className="chore-card result-card">
                <p className="eyebrow">HERE’S WHAT HAPPENED</p>
                <p className="outcome-copy">{resultCopy}</p>
                {myPoints !== null && !nobodyMoved && (
                  <p className="outcome-copy outcome-points">+{myPoints}</p>
                )}
              </div>
            </>
          ) : (
            <div className="chore-card">
              <p className="eyebrow">ON THE LINE TODAY</p>
              <h1>{chore}</h1>
              <p>Someone has to do it. Right?</p>
            </div>
          )}

          <div className="players-grid">
            <PlayerCard
              label="YOU"
              handle={myHandle}
              reputation={reputations?.me ?? EMPTY_REPUTATION}
            />
            <PlayerCard
              label="OPPONENT"
              handle={opponentHandle}
              reputation={reputations?.opponent ?? EMPTY_REPUTATION}
            />
          </div>

          {isFinished ? (
            <>
              <div className="revealed-moves">
                <span>
                  You <strong>{myMove === "split" ? "CHIP IN" : myMove === "steal" ? "BAIL" : "NO MOVE"}</strong>
                </span>
                <span>
                  Them{" "}
                  <strong>{opponentMove === "split" ? "CHIP IN" : opponentMove === "steal" ? "BAIL" : "NO MOVE"}</strong>
                </span>
              </div>
              <button
                className="primary-button"
                onClick={() => {
                  sessionStorage.removeItem("splitsteal-match");
                  setMatchId(null);
                  setMatch(null);
                  setSelected(null);
                  setReputations(null);
                  setError("");
                  setPhase("waiting");
                }}
              >
                Go again <span aria-hidden="true">↗</span>
              </button>
              <div className="result-actions">
                {exitButton}
                <button
                  type="button"
                  className="exit-button"
                  onClick={() => setScoresOpen(true)}
                >
                  Scores
                </button>
              </div>
            </>
          ) : (
            <>
              <p className="decision-caption" role="status">
                {myMove
                  ? `You chose ${myMove === "split" ? "CHIP IN" : "BAIL"}. Waiting for the reveal…`
                  : secondsLeft === 0
                    ? "Time’s up. Settling the round…"
                    : !reputations
                      ? "Loading both reputations before you choose…"
                      : "Read the history. Make your call."}
              </p>
              <div className="move-buttons">
                <button
                  className="move-button move-button--split"
                  disabled={
                    !isOpen ||
                    !reputations ||
                    myId !== userId ||
                    Boolean(myMove) ||
                    submitting ||
                    secondsLeft === 0
                  }
                  onClick={() => void submitMove("split")}
                >
                  <span className="move-icon" aria-hidden="true">=</span>
                  <strong>CHIP IN</strong>
                  <span>we share it</span>
                </button>
                <button
                  className="move-button move-button--steal"
                  disabled={
                    !isOpen ||
                    !reputations ||
                    myId !== userId ||
                    Boolean(myMove) ||
                    submitting ||
                    secondsLeft === 0
                  }
                  onClick={() => void submitMove("steal")}
                >
                  <span className="move-icon" aria-hidden="true">×</span>
                  <strong>BAIL</strong>
                  <span>you do it, I walk</span>
                </button>
              </div>
              <p className="fine-print">
                Choices stay hidden until the round closes.
              </p>
            </>
          )}
        </section>
      )}

      {error && (
        <p className="error-message" role="alert">
          {error}
        </p>
      )}

      <footer className="app-footer">SMALL CHOICES. SHARED CONSEQUENCES.</footer>

      {infoOpen && (
        <div className="popup-backdrop" role="presentation" onClick={() => setInfoOpen(false)}>
          <div
            className="popup"
            role="dialog"
            aria-label="Rules"
            onClick={(event) => event.stopPropagation()}
          >
            <p><strong>Both chip in.</strong> You share the chore. Pays 3× your heat and raises it.</p>
            <p><strong>One bails.</strong> The other person does it. Pays 5× and resets heat.</p>
            <p><strong>Both bail.</strong> Nobody does it. Pays 1×.</p>
            <p>30 seconds to answer.</p>
            <button type="button" className="primary-button" onClick={() => setInfoOpen(false)}>
              Close
            </button>
          </div>
        </div>
      )}

      {scoresOpen && (
        <div className="popup-backdrop" role="presentation" onClick={() => setScoresOpen(false)}>
          <div
            className="popup"
            role="dialog"
            aria-label={roomLink ? `Room ${roomLink.code} scores` : "Leaderboard"}
            onClick={(event) => event.stopPropagation()}
          >
            <section className="leaderboard-section leaderboard-section--popup">
              <div className="section-heading">
                {roomLink ? (
                  <h2>ROOM {roomLink.code || "—"}</h2>
                ) : (
                  <>
                    <h2>THE BLOCK</h2>
                    <span className="eyebrow">LEADERBOARD</span>
                  </>
                )}
              </div>
              {!supabase ? (
                <p className="empty-state">Waiting for configuration</p>
              ) : leaderboardStatus ? (
                <p className="empty-state">{leaderboardStatus}</p>
              ) : (
                <ol className="leaderboard-list">
                  {leaderboard.map((row, index) => (
                    <li key={text(row, ["player_id", "id", "handle"]) || index}>
                      <span className="rank">{String(index + 1).padStart(2, "0")}</span>
                      <span className="leader-handle">
                        {atHandle(text(row, ["handle"]) || "anonymous")}
                      </span>
                      <span className="leader-score">
                        {text(row, ["score", "points", "wins"]) || "—"}
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </section>
            <button type="button" className="primary-button" onClick={() => setScoresOpen(false)}>
              Close
            </button>
          </div>
        </div>
      )}

      {qrOpen && (
        <div className="popup-backdrop" role="presentation" onClick={() => setQrOpen(false)}>
          <div
            className="popup"
            role="dialog"
            aria-label="QR code"
            onClick={(event) => event.stopPropagation()}
          >
            <QRCodeSVG
              value={BUILDER_DAY_URL}
              size={160}
              level="M"
              marginSize={4}
              bgColor="#ffffff"
              fgColor="#111111"
              title="Open Split or Steal: NYC"
            />
            <button type="button" className="primary-button" onClick={() => setQrOpen(false)}>
              Close
            </button>
          </div>
        </div>
      )}
    </main>
  );
}
