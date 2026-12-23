"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import { finalizeEvent, generateSecretKey, getPublicKey, nip19 } from "nostr-tools";
import type { Event as NostrEvent, EventTemplate } from "nostr-tools/pure";
import type { Call } from "@/lib/direction";
import type { HorizonId } from "@/lib/horizons";
import { GUESS_SEALED_EVENT } from "@/lib/ritual";
import {
  type Confidence,
  commitEventTemplate,
  hashGuess,
  hexToBytes,
  randomSecret,
  revealEventTemplate,
  bytesToHex,
} from "@/lib/guess-protocol";

type GuessRound = {
  windowId: string;
  lockAt: string;
  settleAt: string;
  phase: string;
};

type HorizonRound = {
  horizon: HorizonId;
  label: string;
  windowId: string;
  lockAt: string;
  settleAt: string;
};

type PublicGuess = {
  windowId: string;
  horizon: HorizonId;
  sealVersion: 1 | 2;
  settleAt: string;
  pubkey: string;
  commitment: string;
  phase: string;
  locked: boolean;
  revealed: boolean;
  guess?: Call;
  confidence?: Confidence;
  secret?: string;
  hit?: boolean;
  unrevealed?: boolean;
  scoredAt?: string;
};

type Tally = { settled: number; hits: number; misses: number; hitRate: number | null };

type CrowdCall = { horizon: HorizonId; guesses: number; probabilityUp: number | null; call: Call | null };

type Board = {
  commit: GuessRound;
  reveal: GuessRound;
  rounds: HorizonRound[];
  guesses: PublicGuess[];
  ranked: Array<{ pubkey: string; settled: number; hitRate: number }>;
  crowd: { call: Call | null; upWeight: number; downWeight: number; rankedKeys: number };
  crowdCalls: CrowdCall[];
  crowdRecords: Partial<{ [key in HorizonId]: Tally }>;
};

export type Profile = {
  pubkey: string;
  total: Tally;
  byHorizon: Array<Tally & { horizon: HorizonId; brier: number | null; headToHead: { windows: number; yourHits: number; botHits: number } }>;
  streak: { current: number; best: number };
  ranked: boolean;
  minSettledForRank: number;
  beatTheBot: boolean;
  guesses: PublicGuess[];
};

type LocalSeal = { guess: Call; secret: string; commitment: string; horizon?: HorizonId; confidence?: Confidence };

const KEY_STORAGE = "bitcoinupordown.nostr.sk";
const SEAL_STORAGE = "bitcoinupordown.seals";
const BACKUP_STORAGE = "bitcoinupordown.nostr.backedup";

function subscribeToStoredKey(onStoreChange: () => void) {
  window.addEventListener("storage", onStoreChange);
  return () => window.removeEventListener("storage", onStoreChange);
}

function storedKeyHex(): string | null {
  return window.localStorage.getItem(KEY_STORAGE);
}

function loadLocalKey(hex: string | null): Uint8Array | null {
  if (!hex) return null;
  try {
    return hexToBytes(hex);
  } catch {
    return null;
  }
}

function loadSeals(): Record<string, LocalSeal> {
  try {
    return JSON.parse(window.localStorage.getItem(SEAL_STORAGE) || "{}") as Record<string, LocalSeal>;
  } catch {
    return {};
  }
}

/** Version 1 seals were stored under the bare window id; version 2 under window and horizon. */
function sealKey(windowId: string, horizon: HorizonId, sealVersion: 1 | 2 = 2) {
  return sealVersion === 1 ? windowId : `${windowId}:${horizon}`;
}

function saveSeal(key: string, seal: LocalSeal) {
  const seals = loadSeals();
  seals[key] = seal;
  window.localStorage.setItem(SEAL_STORAGE, JSON.stringify(seals));
}

const HORIZON_LABELS: { [key in HorizonId]: string } = { "1d": "1 day", "7d": "1 week", "30d": "1 month", "365d": "1 year" };

function pct(value: number | null | undefined) {
  return value == null ? "—" : `${(value * 100).toFixed(1)}%`;
}

function statusOf(guess: PublicGuess): string {
  if (guess.scoredAt) return guess.unrevealed ? "Miss (not revealed)" : guess.hit ? "Hit" : "Miss";
  if (!guess.locked) return "Sealed — locks at 9:00 AM Eastern, then reveals automatically";
  if (!guess.revealed) return "Locked — revealing automatically, or reveal it yourself";
  return `Locked — settles ${guess.settleAt.slice(0, 10)}`;
}

async function timeLockReveal(event: NostrEvent, lockAt: string): Promise<{ round: number; ciphertext: string } | undefined> {
  try {
    const { roundAtOrAfter } = await import("@/lib/drand-round");
    const { Buffer, mainnetClient, timelockEncrypt } = await import("tlock-js");
    const round = roundAtOrAfter(new Date(lockAt));
    const ciphertext = await timelockEncrypt(round, Buffer.from(JSON.stringify(event), "utf8"), mainnetClient());
    return { round, ciphertext };
  } catch {
    return undefined;
  }
}

async function signWithIdentity(
  template: EventTemplate,
  localKey: Uint8Array | null,
  useExtension: boolean,
): Promise<NostrEvent> {
  if (useExtension) {
    if (!window.nostr) throw new Error("No Nostr extension found");
    return window.nostr.signEvent(template);
  }
  if (!localKey) throw new Error("Create or unlock a key first");
  return finalizeEvent(template, localKey);
}

export function GuessPanel({
  initialBoard,
  showPublicCommitments = true,
}: {
  initialBoard: Board;
  showPublicCommitments?: boolean;
}) {
  const storedHex = useSyncExternalStore(subscribeToStoredKey, storedKeyHex, () => null);
  const storedKey = loadLocalKey(storedHex);
  const [draftKey, setDraftKey] = useState<Uint8Array | null>(null);
  const [extensionPubkey, setExtensionPubkey] = useState<string | null>(null);
  const [pendingNsec, setPendingNsec] = useState<string | null>(null);
  const [savedAck, setSavedAck] = useState(false);
  const [board, setBoard] = useState<Board>(initialBoard);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [savedHex, setSavedHex] = useState<string | null>(null);
  const backupAck = useSyncExternalStore(
    subscribeToStoredKey,
    () => window.localStorage.getItem(BACKUP_STORAGE) === "1",
    () => true,
  );

  const localKey = draftKey ?? loadLocalKey(savedHex) ?? storedKey;
  const pubkey = extensionPubkey ?? (localKey ? getPublicKey(localKey) : null);
  const npub = pubkey ? nip19.npubEncode(pubkey) : null;
  const remindBackup = Boolean(localKey && !extensionPubkey && !backupAck);
  const backupNsec = pendingNsec ?? (remindBackup && localKey ? nip19.nsecEncode(localKey) : null);

  const [confidence, setConfidence] = useState<Confidence | "">("");
  const [profile, setProfile] = useState<Profile | null>(null);

  const mine = useMemo(() => board.guesses.filter((guess) => guess.pubkey === pubkey), [board, pubkey]);
  const sealedToday = (horizon: HorizonId) =>
    mine.find((guess) => guess.windowId === board.commit.windowId && guess.horizon === horizon);
  const revealable = mine.filter((guess) => guess.locked && !guess.revealed && !guess.scoredAt && guess.phase === "reveal");

  async function refresh() {
    const response = await fetch("/api/guesses");
    const payload = (await response.json()) as Board & { error?: string };
    if (!response.ok) throw new Error(payload.error || "Could not load guesses");
    setBoard(payload);
    if (pubkey) await loadProfile(pubkey);
  }

  async function loadProfile(key: string) {
    const response = await fetch(`/api/guesses/profile?pubkey=${key}`);
    const payload = (await response.json()) as Profile & { error?: string };
    if (!response.ok) throw new Error(payload.error || "Could not load your profile");
    setProfile(payload);
  }

  async function signInExtension() {
    setError(null);
    if (!window.nostr) {
      setError("No Nostr extension found. Create a key in this browser instead.");
      return;
    }
    const nextPubkey = await window.nostr.getPublicKey();
    setExtensionPubkey(nextPubkey);
    setNotice("Signed in with your Nostr extension. This site never sees the private key.");
  }

  function rememberKey(secret: Uint8Array) {
    const hex = bytesToHex(secret);
    window.localStorage.setItem(KEY_STORAGE, hex);
    setSavedHex(hex);
    setDraftKey(secret);
    setPendingNsec(nip19.nsecEncode(secret));
    setExtensionPubkey(null);
    setSavedAck(false);
  }

  function createKey() {
    setError(null);
    rememberKey(generateSecretKey());
    setNotice(null);
  }

  function confirmSavedKey() {
    if (!savedAck) return;
    window.localStorage.setItem(BACKUP_STORAGE, "1");
    setDraftKey(null);
    setPendingNsec(null);
    setNotice("Key saved in this browser. Keep the backup you copied; we cannot recover it.");
  }

  async function submitGuess(horizon: HorizonId, guess: Call, identity?: { key: Uint8Array | null; pubkey: string; extension: boolean }) {
    const key = identity?.key ?? localKey;
    const who = identity?.pubkey ?? pubkey;
    const extension = identity?.extension ?? Boolean(extensionPubkey);
    if (!who || !board) return;
    setBusy(true);
    setError(null);
    try {
      const windowId = board.commit.windowId;
      const secret = randomSecret();
      const level = confidence || undefined;
      const commitment = await hashGuess({ windowId, pubkey: who, guess, secret, horizon, confidence: level });
      const event = await signWithIdentity(
        commitEventTemplate(windowId, commitment, undefined, horizon),
        key,
        extension,
      );
      // Keep the secret before sending, so a slow response never loses the only copy.
      saveSeal(sealKey(windowId, horizon), { guess, secret, commitment, horizon, confidence: level });
      const reveal = await signWithIdentity(
        horizon === "1d" && !level
          ? revealEventTemplate(windowId, guess, secret, undefined, { horizon })
          : revealEventTemplate(windowId, guess, secret, undefined, { horizon, confidence: level }),
        key,
        extension,
      );
      const timelock = await timeLockReveal(reveal, board.commit.lockAt);
      const response = await fetch("/api/guesses", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(timelock ? { event, timelock } : { event }),
      });
      const payload = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(payload.error || "Could not seal guess");
      window.dispatchEvent(new Event(GUESS_SEALED_EVENT));
      setNotice(
        timelock
          ? `${HORIZON_LABELS[horizon]} guess sealed. Only the hash is public until the 9:00 AM Eastern lock, then it reveals automatically.`
          : `${HORIZON_LABELS[horizon]} guess sealed. Only the hash is public until the 9:00 AM Eastern lock. Reveal it after the lock if automatic reveal is unavailable.`,
      );
      await refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not seal guess");
    } finally {
      setBusy(false);
    }
  }

  async function oneTap(horizon: HorizonId, guess: Call) {
    if (pubkey) {
      await submitGuess(horizon, guess);
      return;
    }
    const secret = generateSecretKey();
    rememberKey(secret);
    await submitGuess(horizon, guess, { key: secret, pubkey: getPublicKey(secret), extension: false });
  }

  async function revealAll() {
    if (!pubkey || !board) return;
    setBusy(true);
    setError(null);
    const seals = loadSeals();
    let revealed = 0;
    const problems: string[] = [];
    try {
      for (const row of revealable) {
        const seal = seals[sealKey(row.windowId, row.horizon, row.sealVersion)];
        if (!seal) {
          problems.push(`${row.windowId} ${HORIZON_LABELS[row.horizon]}: this browser does not hold its secret`);
          continue;
        }
        const event = await signWithIdentity(
          row.sealVersion === 1
            ? revealEventTemplate(row.windowId, seal.guess, seal.secret)
            : revealEventTemplate(row.windowId, seal.guess, seal.secret, undefined, {
                horizon: row.horizon,
                confidence: seal.confidence,
              }),
          localKey,
          Boolean(extensionPubkey),
        );
        const response = await fetch("/api/guesses/reveal", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ event }),
        });
        const payload = (await response.json()) as { error?: string };
        if (!response.ok) problems.push(`${row.windowId} ${HORIZON_LABELS[row.horizon]}: ${payload.error || "reveal failed"}`);
        else revealed += 1;
      }
      if (revealed) setNotice(`Revealed ${revealed} locked guess${revealed === 1 ? "" : "es"}. Anyone can hash them and check the commitments.`);
      if (problems.length) setError(problems.join("; "));
      await refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not reveal guesses");
    } finally {
      setBusy(false);
    }
  }

  async function exportRecord() {
    if (!pubkey) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/guesses/record?pubkey=${pubkey}`);
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Could not export record");
      const blob = new Blob([`${JSON.stringify(payload, null, 2)}\n`], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `bitcoinupordown-${pubkey.slice(0, 12)}-record.json`;
      link.click();
      URL.revokeObjectURL(url);
      setNotice("Signed track record downloaded. Anyone can verify the signatures and hashes.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not export record");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="guess-panel">
      <h2>Will Bitcoin be up or down tomorrow?</h2>

      {(() => {
        const day = board.rounds.find((round) => round.horizon === "1d");
        const sealed = day ? sealedToday("1d") : undefined;
        return (
          <div className="one-tap">
            <p className="note">
              1-day guess for {board.commit.windowId}. Locks {new Date(board.commit.lockAt).toLocaleString()}.
            </p>
            {sealed ? (
              <p className="note">{statusOf(sealed)}</p>
            ) : (
              <div className="one-tap-actions">
                <button type="button" className="one-tap-up" disabled={busy} onClick={() => oneTap("1d", "up")}>
                  Up
                </button>
                <button type="button" className="one-tap-down" disabled={busy} onClick={() => oneTap("1d", "down")}>
                  Down
                </button>
              </div>
            )}
          </div>
        );
      })()}

      <p className="note">
        One tap seals a 1-day guess. No email, name, or password. A new visitor gets a Nostr key in this
        browser on the first tap. Guesses lock at 9:00 AM Eastern and then reveal automatically. An
        unrevealed guess still counts as a miss.
      </p>

      <div className="guess-actions">
        <button type="button" onClick={() => signInExtension().catch((caught) => setError(String(caught)))}>
          Sign in with Nostr extension
        </button>
        {!pubkey ? (
          <button type="button" onClick={createKey}>
            Create a key in this browser
          </button>
        ) : null}
      </div>

      {pubkey ? (
        <p className="note">
          Signed in as <code>{npub}</code>
        </p>
      ) : null}

      {backupNsec ? (
        <div className="key-warning">
          <p>
            Save this private key now. We never receive it, and we cannot recover it. If you lose it, this
            track record is gone.
          </p>
          <p>
            <code>{backupNsec}</code>
          </p>
          <label>
            <input type="checkbox" checked={savedAck} onChange={(event) => setSavedAck(event.target.checked)} /> I
            saved this key and understand it cannot be recovered.
          </label>
          <button type="button" disabled={!savedAck} onClick={confirmSavedKey}>
            I saved this key
          </button>
        </div>
      ) : null}

      <details className="more-guesses">
        <summary>Other horizons and confidence</summary>
        <label className="confidence">
          Confidence (optional){" "}
          <select value={confidence} onChange={(event) => setConfidence(event.target.value as Confidence | "")}>
            <option value="">None</option>
            <option value="low">Low (60%)</option>
            <option value="medium">Medium (75%)</option>
            <option value="high">High (90%)</option>
          </select>
        </label>
        <div className="call-grid">
          {board.rounds
            .filter((round) => round.horizon !== "1d")
            .map((round) => {
              const sealed = sealedToday(round.horizon);
              return (
                <article className="call-box" key={round.horizon}>
                  <h3>{round.label}</h3>
                  {sealed ? (
                    <p className="note">{statusOf(sealed)}</p>
                  ) : (
                    <div className="guess-actions">
                      <button type="button" disabled={busy} onClick={() => oneTap(round.horizon, "up")}>
                        Up
                      </button>
                      <button type="button" disabled={busy} onClick={() => oneTap(round.horizon, "down")}>
                        Down
                      </button>
                    </div>
                  )}
                  <p className="note">Settles {round.settleAt.slice(0, 10)}</p>
                </article>
              );
            })}
        </div>
      </details>

      {pubkey ? (
        <>
          {revealable.length > 0 ? (
            <div className="guess-actions">
              <button type="button" disabled={busy} onClick={() => revealAll()}>
                Reveal {revealable.length} locked guess{revealable.length === 1 ? "" : "es"}
              </button>
            </div>
          ) : null}
          <div className="guess-actions">
            <button
              type="button"
              disabled={busy}
              onClick={() => loadProfile(pubkey).catch((caught) => setError(String(caught)))}
            >
              Show my profile
            </button>
            <button type="button" disabled={busy} onClick={() => exportRecord()}>
              Export signed track record
            </button>
          </div>
          {profile && profile.pubkey === pubkey ? <ProfileView profile={profile} /> : null}
        </>
      ) : null}

      <div>
        <h3>The crowd vs the bot</h3>
        <p className="note">
          The crowd is the plain average of every revealed guess, one key one vote, weighted by stated confidence. It is
          scored against the same 9:00 AM prices as the house call.
        </p>
        <table>
          <thead>
            <tr>
              <th>Horizon</th>
              <th>Crowd now ({board.reveal.windowId})</th>
              <th>Crowd settled</th>
              <th>Crowd hit rate</th>
            </tr>
          </thead>
          <tbody>
            {board.crowdCalls.map((row) => {
              const rec = board.crowdRecords[row.horizon];
              return (
                <tr key={row.horizon}>
                  <td>{HORIZON_LABELS[row.horizon]}</td>
                  <td className={row.call ?? "flat"}>
                    {row.call ? `${row.call === "up" ? "Up" : "Down"} (${pct(row.probabilityUp)} up, ${row.guesses} guesses)` : "No revealed guesses"}
                  </td>
                  <td>{rec?.settled ?? 0}</td>
                  <td>{pct(rec?.hitRate)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div>
        {showPublicCommitments ? (
          <>
            <h3>Public commitments</h3>
            {board.guesses.length === 0 ? (
              <p className="note">No sealed guesses yet.</p>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>Window</th>
                    <th>Horizon</th>
                    <th>Key</th>
                    <th>Commitment</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {board.guesses.map((guess) => (
                    <tr key={`${guess.windowId}-${guess.horizon}-${guess.pubkey}`}>
                      <td>{guess.windowId}</td>
                      <td>{HORIZON_LABELS[guess.horizon]}</td>
                      <td>
                        <a href={`/profile/${guess.pubkey}`}>
                          <code>{guess.pubkey.slice(0, 12)}</code>
                        </a>
                      </td>
                      <td>
                        <code>{guess.commitment.slice(0, 16)}</code>
                      </td>
                      <td>
                        {guess.revealed ? `${guess.guess}${guess.confidence ? ` (${guess.confidence})` : ""} · ` : ""}
                        {statusOf(guess)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </>
        ) : (
          <p className="note">
            Public commitment hashes live on the <a href="/proof">proof page</a>.
          </p>
        )}
        <h3>Top guessers</h3>
        {board.ranked.length === 0 ? (
          <p className="note">Nobody is ranked yet. A key needs 5 settled guesses first.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>Key</th>
                <th>Settled</th>
                <th>Hit rate</th>
              </tr>
            </thead>
            <tbody>
              {board.ranked.slice(0, 20).map((row, index) => (
                <tr key={row.pubkey}>
                  <td>{index + 1}</td>
                  <td>
                    <a href={`/profile/${row.pubkey}`}>
                      <code>{row.pubkey.slice(0, 12)}</code>
                    </a>
                  </td>
                  <td>{row.settled}</td>
                  <td>{pct(row.hitRate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {notice ? <p className="note">{notice}</p> : null}
      {error ? <p className="down">{error}</p> : null}
    </section>
  );
}

export function ProfileView({ profile }: { profile: Profile }) {
  return (
    <div className="profile">
      <h3>
        Profile {profile.beatTheBot ? <span className="badge">Beat the bot</span> : null}
      </h3>
      <p className="note">
        {profile.total.hits} hits from {profile.total.settled} settled ({pct(profile.total.hitRate)}). Current streak{" "}
        {profile.streak.current}, best {profile.streak.best}.{" "}
        {profile.ranked
          ? "Ranked."
          : `Not ranked yet: ${profile.minSettledForRank - profile.total.settled} more settled guesses needed.`}
      </p>
      <table>
        <thead>
          <tr>
            <th>Horizon</th>
            <th>Settled</th>
            <th>Hit rate</th>
            <th>Brier</th>
            <th>You vs bot (same days)</th>
          </tr>
        </thead>
        <tbody>
          {profile.byHorizon.map((row) => (
            <tr key={row.horizon}>
              <td>{HORIZON_LABELS[row.horizon]}</td>
              <td>{row.settled}</td>
              <td>{pct(row.hitRate)}</td>
              <td>{row.brier == null ? "—" : row.brier.toFixed(3)}</td>
              <td>
                {row.headToHead.windows ? `${row.headToHead.yourHits}–${row.headToHead.botHits} over ${row.headToHead.windows}` : "—"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {profile.guesses.length > 0 ? (
        <table>
          <thead>
            <tr>
              <th>Window</th>
              <th>Horizon</th>
              <th>Guess</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {profile.guesses.map((guess) => (
              <tr key={`${guess.windowId}-${guess.horizon}`}>
                <td>{guess.windowId}</td>
                <td>{HORIZON_LABELS[guess.horizon]}</td>
                <td>{guess.revealed ? `${guess.guess}${guess.confidence ? ` (${guess.confidence})` : ""}` : "Hidden"}</td>
                <td>{statusOf(guess)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </div>
  );
}

declare global {
  interface Window {
    nostr?: {
      getPublicKey(): Promise<string>;
      signEvent(event: EventTemplate): Promise<NostrEvent>;
    };
  }
}
