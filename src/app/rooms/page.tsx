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

type Sheet = "create" | "join" | null;

const NOT_ON = "Rooms are not switched on yet. Try again in a minute.";

function friendly(msg: string): string {
  if (/too many tries/i.test(msg)) return "Too many wrong tries. Wait a minute and try again.";
  return msg;
}

function errorMessage(err: unknown): string {
  if (err && typeof err === "object" && "message" in err) {
    const m = (err as { message?: unknown }).message;
    if (typeof m === "string" && m.trim()) return friendly(m);
  }
  if (typeof err === "string" && err.trim()) return friendly(err);
  return "Something went wrong. Try again.";
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRoomId(v: unknown): v is string {
  return typeof v === "string" && UUID_RE.test(v.trim());
}

type JoinFail = { msg: string; needsPass: boolean };

function goToRoom(id: string, code: string) {
  if (!isRoomId(id)) return; // never redirect to a URL with "null"/"undefined"
  // Keep the ?seat=N test identity (see src/lib/supabase.ts) across the redirect.
  const seat = new URLSearchParams(window.location.search).get("seat");
  const seatPart = seat && /^[0-9]{1,2}$/.test(seat) ? `&seat=${seat}` : "";
  window.location.assign(
    `/?room=${encodeURIComponent(id)}&code=${encodeURIComponent(code.toUpperCase())}${seatPart}`,
  );
}

function cleanCode(raw: string): string {
  return raw.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 8);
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

  // Join from list (public games only; private games open the join sheet)
  const [listError, setListError] = useState<{ id: string; msg: string } | null>(null);

  // Join with code
  const [codeInput, setCodeInput] = useState("");
  const [codePass, setCodePass] = useState("");
  const [codeError, setCodeError] = useState<string | null>(null);
  const [passError, setPassError] = useState<string | null>(null);

  // Sheets: one open at a time.
  const [sheet, setSheet] = useState<Sheet>(null);
  const [focusPass, setFocusPass] = useState(false);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const createBtnRef = useRef<HTMLButtonElement | null>(null);
  const joinBtnRef = useRef<HTMLButtonElement | null>(null);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const codeRef = useRef<HTMLInputElement | null>(null);
  const codePassRef = useRef<HTMLInputElement | null>(null);

  // Invite link: /rooms?code=ABCD
  const [invite, setInvite] = useState<string | null>(null);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const inviteJoinRef = useRef<HTMLButtonElement | null>(null);
  const inviteHandled = useRef(false);

  const signInRequest = useRef<Promise<string> | null>(null);

  useEffect(() => {
    const raw = new URLSearchParams(window.location.search).get("code");
    if (!raw || !/^[A-Za-z]{1,8}$/.test(raw)) return;
    const code = raw.toUpperCase();
    setInvite(code);
    setCodeInput(code);
  }, []);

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

  const inviteRoom = invite && rooms ? rooms.find((r) => r.code.toUpperCase() === invite) ?? null : null;
  const invitePublic = Boolean(inviteRoom && !inviteRoom.is_private);
  const inviteMissing = Boolean(invite && rooms !== null && !inviteRoom);

  const openSheet = useCallback(
    (kind: "create" | "join", opts?: { code?: string; pass?: boolean; from?: HTMLElement | null }) => {
      returnFocus.current =
        opts?.from ?? (kind === "create" ? createBtnRef.current : joinBtnRef.current);
      if (kind === "join") {
        if (opts?.code !== undefined) {
          setCodeInput(opts.code);
          setCodePass("");
        }
        setCodeError(null);
        setPassError(null);
      } else {
        setCreateError(null);
      }
      setFocusPass(Boolean(opts?.pass));
      setSheet(kind);
    },
    [],
  );

  const closeSheet = useCallback(() => {
    setSheet(null);
    const back = returnFocus.current;
    returnFocus.current = null;
    window.setTimeout(() => back?.focus(), 0);
  }, []);

  // Focus the first field (or the passcode when the code is already filled) when a sheet opens.
  useEffect(() => {
    if (!sheet) return;
    const target =
      sheet === "create" ? nameRef.current : focusPass ? codePassRef.current : codeRef.current;
    target?.focus();
  }, [sheet, focusPass]);

  // Escape closes; Tab stays inside the sheet.
  useEffect(() => {
    if (!sheet) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        closeSheet();
        return;
      }
      if (e.key !== "Tab" || !sheetRef.current) return;
      const items = Array.from(
        sheetRef.current.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled])"),
      );
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [sheet, closeSheet]);

  // Invite: once the list has loaded, a public game gets the big Join button; anything else opens
  // the join sheet with the code filled in. Never joins without a tap.
  useEffect(() => {
    if (!invite || inviteHandled.current) return;
    if (rooms === null && !roomsOff) return;
    inviteHandled.current = true;
    if (invitePublic) {
      inviteJoinRef.current?.focus();
      return;
    }
    openSheet("join", { code: invite, pass: true, from: joinBtnRef.current });
  }, [invite, rooms, roomsOff, invitePublic, openSheet]);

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
      if (found.error || !isRoomId(id)) {
        setCreateError(`Game created with code ${code}, but it could not be opened. Tap it in the list.`);
        return;
      }
      goToRoom(id, code);
    } catch (err) {
      setCreateError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  // join_room returns the room uuid on success, NULL (no error) for a wrong or missing passcode,
  // and raises for "no room with that code" / "too many tries".
  async function joinRoom(code: string, passcode: string | null): Promise<JoinFail | null> {
    const client = supabase;
    if (!client) return { msg: "Game is not connected.", needsPass: false };
    const args: { p_code: string; p_passcode?: string } = { p_code: code.trim().toUpperCase() };
    const sentPass = passcode !== null && passcode !== "";
    if (sentPass) args.p_passcode = passcode;
    const { data, error } = await client.rpc("join_room", args);
    if (error) return { msg: errorMessage(error), needsPass: false };
    if (!isRoomId(data)) {
      return {
        msg: sentPass ? "Wrong passcode. Try again." : "This game needs a passcode.",
        needsPass: true,
      };
    }
    goToRoom(data.trim(), args.p_code);
    return null;
  }

  // A join without a passcode came back empty: open the join sheet on the passcode field.
  function askForPasscode(code: string, msg: string, from: HTMLElement | null) {
    openSheet("join", { code: code.toUpperCase(), pass: true, from });
    setPassError(msg);
  }

  async function joinInvite() {
    if (!ready || !invite) return;
    setBusy(true);
    setInviteError(null);
    try {
      const fail = await joinRoom(invite, null);
      if (fail?.needsPass) askForPasscode(invite, fail.msg, inviteJoinRef.current);
      else if (fail) setInviteError(fail.msg);
    } catch (err) {
      setInviteError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function tapRoom(room: OpenRoom, el: HTMLElement) {
    if (!ready) return;
    if (room.is_private) {
      openSheet("join", { code: room.code.toUpperCase(), pass: true, from: el });
      return;
    }
    setBusy(true);
    setListError(null);
    try {
      const fail = await joinRoom(room.code, null);
      if (fail?.needsPass) askForPasscode(room.code, fail.msg, el);
      else if (fail) setListError({ id: room.id, msg: fail.msg });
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
      setCodeError("Type the game code.");
      return;
    }
    setBusy(true);
    setCodeError(null);
    setPassError(null);
    try {
      const fail = await joinRoom(codeInput, codePass);
      if (fail?.needsPass) {
        setPassError(fail.msg);
        codePassRef.current?.focus();
      } else if (fail) {
        setCodeError(fail.msg);
      }
    } catch (err) {
      setCodeError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className={`phone-shell ${styles.shell}`}>
      <header className="app-header">
        <Link className="wordmark" href="/" aria-label="Split or Steal home">
          SPLIT <span>/</span> STEAL
        </Link>
        <span className="city-tag">NYC</span>
      </header>

      <section className={`screen ${styles.page}`}>
        <div className={styles.topRow}>
          <Link href="/" className={styles.homeLink}>
            ← Home
          </Link>
          {supabaseConfigured && supabase && (
            <p className={styles.who}>
              {handle ? `You are @${handle.replace(/^@+/, "")}` : authError ? "" : "Signing you in…"}
            </p>
          )}
        </div>
        <h1 className={styles.title}>Rooms</h1>

        {!supabaseConfigured || !supabase ? (
          <p className="error-message">The game is not connected yet. Try again in a minute.</p>
        ) : (
          <>
            {authError && <p className={`error-message ${styles.tightError}`}>{authError}</p>}

            <div className={styles.body}>
              {/* Open games: scrolls inside its own box */}
              <div className={styles.listBox}>
                <div className="section-heading">
                  <h2 id="open-games-heading">OPEN GAMES</h2>
                </div>
                <div className={styles.listScroll} role="region" aria-labelledby="open-games-heading">
                  {roomsOff ? (
                    <p className={`error-message ${styles.tightError}`}>{NOT_ON}</p>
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
                            onClick={(e) => void tapRoom(room, e.currentTarget)}
                            disabled={!ready}
                            aria-haspopup={room.is_private ? "dialog" : undefined}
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
                          {listError?.id === room.id && (
                            <p className={`error-message ${styles.tightError}`} role="alert">
                              {listError.msg}
                            </p>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              {/* Actions */}
              <div className={styles.actions}>
                {invite && (
                  <div className={styles.invite}>
                    <p className={styles.inviteLine}>You were invited to game {invite}.</p>
                    {invitePublic && (
                      <>
                        <button
                          ref={inviteJoinRef}
                          type="button"
                          className={`primary-button ${styles.bigJoin}`}
                          onClick={() => void joinInvite()}
                          disabled={!ready}
                        >
                          Join {invite} <span>→</span>
                        </button>
                        {inviteError && (
                          <p className={`error-message ${styles.tightError}`} role="alert">
                            {inviteError}
                          </p>
                        )}
                      </>
                    )}
                  </div>
                )}
                <div className={styles.actionRow}>
                  <button
                    ref={createBtnRef}
                    type="button"
                    className={`primary-button ${styles.actionButton}`}
                    onClick={() => openSheet("create", { from: createBtnRef.current })}
                    aria-haspopup="dialog"
                  >
                    Create game
                  </button>
                  <button
                    ref={joinBtnRef}
                    type="button"
                    className={`${styles.actionButton} ${styles.secondaryButton}`}
                    onClick={() => openSheet("join", { from: joinBtnRef.current })}
                    aria-haspopup="dialog"
                  >
                    Join with code
                  </button>
                </div>
              </div>
            </div>

            {sheet && (
              <div className={styles.overlay} onClick={closeSheet}>
                <div
                  ref={sheetRef}
                  className={styles.sheet}
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="sheet-title"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className={styles.sheetHead}>
                    <h2 id="sheet-title" className={styles.sheetTitle}>
                      {sheet === "create" ? "CREATE A GAME" : "JOIN WITH CODE"}
                    </h2>
                    <button type="button" className={styles.closeButton} onClick={closeSheet}>
                      Close <span aria-hidden="true">✕</span>
                    </button>
                  </div>

                  {sheet === "create" ? (
                    <form className={styles.form} onSubmit={(e) => void createRoom(e)}>
                      <label className={styles.label} htmlFor="room-name">
                        Name (optional)
                      </label>
                      <input
                        ref={nameRef}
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
                        <p className={`error-message ${styles.tightError}`} role="alert">
                          {createError}
                        </p>
                      )}
                    </form>
                  ) : (
                    <form className={styles.form} onSubmit={(e) => void submitCode(e)}>
                      {invite && codeInput === invite && (
                        <p className={styles.inviteLine}>You were invited to game {invite}.</p>
                      )}
                      <label className={styles.label} htmlFor="join-code">
                        Game code
                      </label>
                      <input
                        ref={codeRef}
                        id="join-code"
                        className={`${styles.input} ${styles.codeInput}`}
                        type="text"
                        autoComplete="off"
                        autoCapitalize="characters"
                        maxLength={8}
                        value={codeInput}
                        onChange={(e) => setCodeInput(cleanCode(e.target.value))}
                        placeholder="ABCD"
                      />
                      <label className={styles.label} htmlFor="join-pass">
                        Passcode (if it has one)
                      </label>
                      <input
                        id="join-pass"
                        ref={codePassRef}
                        className={styles.input}
                        type="password"
                        autoComplete="off"
                        maxLength={32}
                        value={codePass}
                        onChange={(e) => setCodePass(e.target.value)}
                        aria-describedby={passError ? "join-pass-error" : undefined}
                      />
                      {passError && (
                        <p id="join-pass-error" className={`error-message ${styles.tightError}`} role="alert">
                          {passError}
                        </p>
                      )}
                      <button type="submit" className="primary-button" disabled={!ready}>
                        Join game <span>→</span>
                      </button>
                      {inviteMissing && codeInput === invite && (
                        <p className={`error-message ${styles.tightError}`} role="alert">
                          No game with code {invite}. Check the code or start your own.
                        </p>
                      )}
                      {codeError && (
                        <p className={`error-message ${styles.tightError}`} role="alert">
                          {codeError}
                        </p>
                      )}
                    </form>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </section>

      <footer className={`app-footer ${styles.footer}`}>SMALL CHOICES. SHARED CONSEQUENCES.</footer>
    </main>
  );
}
