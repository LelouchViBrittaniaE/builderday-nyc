"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { supabase, supabaseConfigured } from "@/lib/supabase";
import styles from "./rooms.module.css";

// Copied from src/app/page.tsx (do not import from the game page).
const HANDLE_WORDS = [
  "pigeon", "bagel", "otter", "taxi", "metro", "pretzel", "ferry",
  "stoop", "bodega", "knight", "harbor", "lantern", "sparrow", "comet",
];

function randomHandle(): string {
  const word = HANDLE_WORDS[Math.floor(Math.random() * HANDLE_WORDS.length)];
  return `${word}${Math.floor(Math.random() * 90) + 10}`;
}

type OpenRoom = {
  id: string;
  code: string;
  name: string | null;
  is_private: boolean;
  created_at: string;
  members: number;
  waiting: number;
  live_matches: number;
  last_active: string | null;
};

const NOT_ON = "Rooms are not switched on yet. Try again in a minute.";

function errorMessage(err: unknown): string {
  if (err && typeof err === "object" && "message" in err) {
    const m = (err as { message?: unknown }).message;
    if (typeof m === "string" && m.trim()) return m;
  }
  if (typeof err === "string" && err.trim()) return err;
  return "Something went wrong. Try again.";
}

function goToRoom(id: string, code: string) {
  window.location.assign(
    `/?room=${encodeURIComponent(id)}&code=${encodeURIComponent(code.toUpperCase())}`,
  );
}

function activity(room: OpenRoom): number {
  const t = Date.parse(room.last_active || room.created_at);
  return Number.isFinite(t) ? t : 0;
}

export default function RoomsPage() {
  const [userId, setUserId] = useState<string | null>(null);
  const [handle, setHandle] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);

  const [rooms, setRooms] = useState<OpenRoom[] | null>(null);
  const [roomsOff, setRoomsOff] = useState(false);

  const [busy, setBusy] = useState(false);

  // Create form
  const [newName, setNewName] = useState("");
  const [newPass, setNewPass] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);

  // Join from list
  const [openPrivate, setOpenPrivate] = useState<string | null>(null);
  const [listPass, setListPass] = useState("");
  const [listError, setListError] = useState<{ id: string; msg: string } | null>(null);

  // Have a code?
  const [codeInput, setCodeInput] = useState("");
  const [codePass, setCodePass] = useState("");
  const [codeError, setCodeError] = useState<string | null>(null);

  const signInRequest = useRef<Promise<string> | null>(null);

  // Sign in exactly like the game: reuse the session; only sign in anonymously if none.
  useEffect(() => {
    const client = supabase;
    if (!client) return;
    let active = true;
    if (!signInRequest.current) {
      signInRequest.current = client.auth.getSession().then(async ({ data }) => {
        if (data.session?.user) return data.session.user.id;
        const { data: d, error } = await client.auth.signInAnonymously();
        if (error) throw error;
        if (!d.user) throw new Error("Could not sign in.");
        return d.user.id;
      });
    }
    signInRequest.current
      .then((id) => {
        if (active) setUserId(id);
      })
      .catch((err: unknown) => {
        if (active) setAuthError(`Unable to sign in: ${errorMessage(err)}`);
      });
    return () => {
      active = false;
    };
  }, []);

  // Make sure the player has a handle.
  useEffect(() => {
    const client = supabase;
    if (!client || !userId || handle) return;
    let active = true;
    void (async () => {
      try {
        const existing = await client
          .from("reputation")
          .select("handle")
          .eq("id", userId)
          .maybeSingle();
        if (!active) return;
        const row = existing.data as { handle?: string } | null;
        if (row?.handle) {
          setHandle(row.handle);
          return;
        }
        const h = randomHandle();
        const { error } = await client.rpc("set_handle", { h });
        if (!active) return;
        if (error) {
          setAuthError(errorMessage(error));
          return;
        }
        setHandle(h);
      } catch (err) {
        if (active) setAuthError(errorMessage(err));
      }
    })();
    return () => {
      active = false;
    };
  }, [userId, handle]);

  // Poll open_rooms every 3 seconds.
  const loadRooms = useCallback(async () => {
    const client = supabase;
    if (!client) return;
    try {
      const { data, error } = await client
        .from("open_rooms")
        .select("id,code,name,is_private,created_at,members,waiting,live_matches,last_active")
        .limit(100);
      if (error || !Array.isArray(data)) {
        setRoomsOff(true);
        return;
      }
      const list = (data as OpenRoom[]).slice().sort((a, b) => activity(b) - activity(a));
      setRooms(list);
      setRoomsOff(false);
    } catch {
      setRoomsOff(true);
    }
  }, []);

  useEffect(() => {
    if (!supabase) return;
    void loadRooms();
    const timer = window.setInterval(() => void loadRooms(), 3000);
    return () => window.clearInterval(timer);
  }, [loadRooms]);

  const ready = Boolean(supabase && userId && handle) && !busy;

  async function createRoom(e: FormEvent) {
    e.preventDefault();
    const client = supabase;
    if (!client || !ready) return;
    setBusy(true);
    setCreateError(null);
    try {
      const name = newName.trim();
      const pass = newPass;
      const { data, error } = await client.rpc("create_room", {
        p_name: name || null,
        p_passcode: pass === "" ? null : pass,
      });
      if (error) {
        setCreateError(errorMessage(error));
        return;
      }
      const code = typeof data === "string" ? data.toUpperCase() : "";
      if (!code) {
        setCreateError("The game was made but no code came back. Try again.");
        return;
      }
      const found = await client.from("open_rooms").select("id").eq("code", code).maybeSingle();
      const id = (found.data as { id?: string } | null)?.id;
      if (found.error || !id) {
        setCreateError(`Game ${code} was made but could not be opened. Use "Have a code?" below.`);
        return;
      }
      goToRoom(id, code);
    } catch (err) {
      setCreateError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function joinRoom(code: string, passcode: string | null): Promise<string | null> {
    const client = supabase;
    if (!client) return "Game is not connected.";
    const args: { p_code: string; p_passcode?: string } = { p_code: code.trim().toUpperCase() };
    if (passcode !== null && passcode !== "") args.p_passcode = passcode;
    const { data, error } = await client.rpc("join_room", args);
    if (error) return errorMessage(error);
    if (typeof data !== "string" || !data) return "Could not join that game. Try again.";
    goToRoom(data, args.p_code);
    return null;
  }

  async function tapRoom(room: OpenRoom) {
    if (!ready) return;
    if (room.is_private && openPrivate !== room.id) {
      setOpenPrivate(room.id);
      setListPass("");
      setListError(null);
      return;
    }
    if (room.is_private) return; // passcode form handles submit
    setBusy(true);
    setListError(null);
    try {
      const msg = await joinRoom(room.code, null);
      if (msg) setListError({ id: room.id, msg });
    } catch (err) {
      setListError({ id: room.id, msg: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  async function submitPrivate(e: FormEvent, room: OpenRoom) {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setListError(null);
    try {
      const msg = await joinRoom(room.code, listPass);
      if (msg) setListError({ id: room.id, msg });
    } catch (err) {
      setListError({ id: room.id, msg: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  }

  async function submitCode(e: FormEvent) {
    e.preventDefault();
    if (!ready) return;
    if (!codeInput.trim()) {
      setCodeError("Type the 4-letter code.");
      return;
    }
    setBusy(true);
    setCodeError(null);
    try {
      const msg = await joinRoom(codeInput, codePass);
      if (msg) setCodeError(msg);
    } catch (err) {
      setCodeError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="phone-shell">
      <header className="app-header">
        <Link className="wordmark" href="/" aria-label="Split or Steal home">
          SPLIT <span>/</span> STEAL
        </Link>
        <span className="city-tag">NYC</span>
      </header>

      <section className={`screen ${styles.page}`}>
        <Link href="/" className={styles.homeLink}>
          ← Home
        </Link>
        <p className="eyebrow accent-text">PRIVATE GAMES</p>
        <h1 className={styles.title}>Rooms</h1>

        {!supabaseConfigured || !supabase ? (
          <p className="error-message">
            The game is not connected yet. Try again in a minute.
          </p>
        ) : (
          <>
            <p className="intro-copy">
              {handle ? `You are @${handle.replace(/^@+/, "")}` : authError ? "" : "Signing you in…"}
            </p>
            {authError && <p className="error-message">{authError}</p>}

            {/* Open games */}
            <div className={styles.block}>
              <div className="section-heading">
                <h2>OPEN GAMES</h2>
              </div>
              {roomsOff ? (
                <p className="error-message">{NOT_ON}</p>
              ) : rooms === null ? (
                <p className="empty-state">Loading games…</p>
              ) : rooms.length === 0 ? (
                <p className="empty-state">No games yet. Start one.</p>
              ) : (
                <ul className={styles.roomList}>
                  {rooms.map((room) => (
                    <li key={room.id} className={styles.roomItem}>
                      <button
                        type="button"
                        className={styles.roomButton}
                        onClick={() => void tapRoom(room)}
                        disabled={!ready}
                        aria-expanded={room.is_private ? openPrivate === room.id : undefined}
                      >
                        <span className={styles.roomMain}>
                          <span className={styles.roomName}>
                            {room.is_private && (
                              <span className={styles.lock} aria-label="Private game" role="img">
                                🔒
                              </span>
                            )}
                            {room.name || room.code}
                          </span>
                          <span className={styles.roomMeta}>
                            {room.members ?? 0} in room · {room.waiting ?? 0} waiting
                          </span>
                        </span>
                        <span className={styles.roomCode}>{room.code}</span>
                      </button>
                      {room.is_private && openPrivate === room.id && (
                        <form className={styles.inlineForm} onSubmit={(e) => void submitPrivate(e, room)}>
                          <label className={styles.label} htmlFor={`pass-${room.id}`}>
                            Passcode for {room.code}
                          </label>
                          <input
                            id={`pass-${room.id}`}
                            className={styles.input}
                            type="password"
                            autoComplete="off"
                            value={listPass}
                            onChange={(e) => setListPass(e.target.value)}
                            maxLength={32}
                            autoFocus
                          />
                          <button type="submit" className="primary-button" disabled={!ready}>
                            Join {room.code} <span>→</span>
                          </button>
                        </form>
                      )}
                      {listError?.id === room.id && (
                        <p className="error-message" role="alert">
                          {listError.msg}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {/* Create */}
            <form className={styles.block} onSubmit={(e) => void createRoom(e)}>
              <div className="section-heading">
                <h2>CREATE A GAME</h2>
              </div>
              <label className={styles.label} htmlFor="room-name">
                Name (optional)
              </label>
              <input
                id="room-name"
                className={styles.input}
                type="text"
                maxLength={40}
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Friday crew"
              />
              <label className={styles.label} htmlFor="room-pass">
                Passcode (optional)
              </label>
              <input
                id="room-pass"
                className={styles.input}
                type="text"
                autoComplete="off"
                maxLength={32}
                value={newPass}
                onChange={(e) => setNewPass(e.target.value)}
                aria-describedby="room-pass-hint"
              />
              <p id="room-pass-hint" className={styles.hint}>
                Leave empty for a public game. Otherwise 4 to 32 characters.
              </p>
              <button type="submit" className="primary-button" disabled={!ready}>
                Create game <span>→</span>
              </button>
              {createError && (
                <p className="error-message" role="alert">
                  {createError}
                </p>
              )}
            </form>

            {/* Have a code? */}
            <form className={styles.block} onSubmit={(e) => void submitCode(e)}>
              <div className="section-heading">
                <h2>HAVE A CODE?</h2>
              </div>
              <label className={styles.label} htmlFor="join-code">
                Game code
              </label>
              <input
                id="join-code"
                className={`${styles.input} ${styles.codeInput}`}
                type="text"
                autoComplete="off"
                autoCapitalize="characters"
                maxLength={4}
                value={codeInput}
                onChange={(e) => setCodeInput(e.target.value.toUpperCase().replace(/[^A-Z]/g, ""))}
                placeholder="ABCD"
              />
              <label className={styles.label} htmlFor="join-pass">
                Passcode (if it has one)
              </label>
              <input
                id="join-pass"
                className={styles.input}
                type="password"
                autoComplete="off"
                maxLength={32}
                value={codePass}
                onChange={(e) => setCodePass(e.target.value)}
              />
              <button type="submit" className="primary-button" disabled={!ready}>
                Join game <span>→</span>
              </button>
              {codeError && (
                <p className="error-message" role="alert">
                  {codeError}
                </p>
              )}
            </form>
          </>
        )}
      </section>

      <footer className="app-footer">SMALL CHOICES. SHARED CONSEQUENCES.</footer>
    </main>
  );
}
