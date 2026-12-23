import type { Event as NostrEvent } from "nostr-tools/pure";
import { currentPredictionWindow } from "./clock.ts";
import {
  cleanGuessEvent,
  hashGuess,
  parseCommitEvent,
  parseRevealEvent,
  revealMatchesCommitment,
  type SealInput,
} from "./guess-protocol.ts";
import { commitRound, horizonTimes, phaseForWindow, revealRound } from "./guess-window.ts";
import { findGuess, guessHorizon, loadGuessStore, updateGuessStore, type StoredGuess } from "./guess-store.ts";
import type { TimelockBlob } from "./guess-timelock.ts";
import {
  buildProfile,
  crowdCall,
  crowdRecord,
  rankedKeys,
  summarizeKey,
  weightedCrowdGuess,
} from "./guess-score.ts";
import { HORIZONS, type HorizonId } from "./horizons.ts";
import type { StoredPrediction } from "./store.ts";
import { GuessError } from "./guess-error.ts";

export { GuessError };

/** Most guesses the public board returns at once. */
export const MAX_LISTED_GUESSES = 500;

function publicGuess(guess: StoredGuess, now: Date) {
  const horizon = guessHorizon(guess);
  const { lockAt, settleAt } = horizonTimes(guess.windowId, horizon, now);
  const phase = phaseForWindow(guess.windowId, now, settleAt, lockAt);
  const revealed = Boolean(guess.revealedAt && guess.guess && guess.secret);
  return {
    windowId: guess.windowId,
    horizon,
    sealVersion: guess.sealVersion ?? 1,
    lockAt: lockAt.toISOString(),
    settleAt: settleAt.toISOString(),
    pubkey: guess.pubkey,
    commitment: guess.commitment,
    committedAt: guess.committedAt,
    phase,
    locked: phase !== "commit",
    revealed,
    guess: revealed ? guess.guess : undefined,
    confidence: revealed ? guess.confidence : undefined,
    secret: revealed ? guess.secret : undefined,
    hit: guess.hit,
    unrevealed: guess.unrevealed,
    scoredAt: guess.scoredAt,
    commitEvent: guess.commitEvent,
    revealEvent: revealed ? guess.revealEvent : undefined,
  };
}

/** The rounds open now: one sealing round per horizon, all locking at the next 9:00 AM Eastern. */
export function openRounds(now: Date) {
  const commit = commitRound(now);
  return HORIZONS.map((horizon) => {
    const { settleAt } = horizonTimes(commit.windowId, horizon.id, now);
    return { horizon: horizon.id, label: horizon.label, windowId: commit.windowId, lockAt: commit.lockAt, settleAt: settleAt.toISOString() };
  });
}

/**
 * One window's guesses, or by default everything in play: open for sealing, or locked and not yet
 * settled, plus the latest settled day. Newest first, capped at MAX_LISTED_GUESSES.
 */
export async function listGuesses(dataDir: string, now: Date, windowId?: string, predictions: StoredPrediction[] = []) {
  const reveal = revealRound(now);
  const commit = commitRound(now);
  const store = await loadGuessStore(dataDir);
  const inPlay = (guess: StoredGuess) =>
    windowId
      ? guess.windowId === windowId
      : !guess.scoredAt || guess.windowId === reveal.windowId || guess.windowId === commit.windowId;
  const guesses = store.guesses
    .filter(inPlay)
    .sort((a, b) => b.windowId.localeCompare(a.windowId) || a.committedAt.localeCompare(b.committedAt))
    .slice(0, MAX_LISTED_GUESSES)
    .map((guess) => publicGuess(guess, now));
  const targetWindow = windowId ?? reveal.windowId;
  return {
    commit,
    reveal,
    rounds: openRounds(now),
    currentWindow: currentPredictionWindow(now).id,
    guesses,
    ranked: rankedKeys(store.guesses),
    rankedByHorizon: Object.fromEntries(HORIZONS.map((horizon) => [horizon.id, rankedKeys(store.guesses, undefined, horizon.id)])),
    crowd: weightedCrowdGuess(store.guesses, targetWindow),
    crowdCalls: HORIZONS.map((horizon) => crowdCall(store.guesses, targetWindow, horizon.id)),
    crowdRecords: Object.fromEntries(HORIZONS.map((horizon) => [horizon.id, crowdRecord(store.guesses, predictions, horizon.id)])),
  };
}

export async function acceptCommitment(
  dataDir: string,
  now: Date,
  signed: NostrEvent,
  timelock?: TimelockBlob,
): Promise<StoredGuess> {
  const event = cleanGuessEvent(signed);
  const payload = parseCommitEvent(event);
  const open = commitRound(now).windowId;
  if (payload.windowId !== open) {
    throw new GuessError(`guesses for this window are locked or not open yet; the open window is ${open}`, 409);
  }
  const horizon: HorizonId = payload.horizon ?? "1d";
  if (timelock) {
    const { assertTimelockRound } = await import("./guess-timelock.ts");
    assertTimelockRound(payload.windowId, horizon, timelock.round, now);
  }
  return updateGuessStore(dataDir, (store) => {
    if (findGuess(store, payload.windowId, event.pubkey, horizon)) {
      throw new GuessError(`this key already sealed a ${horizon} guess for the window; guesses cannot be changed`, 409);
    }
    const stored: StoredGuess = {
      windowId: payload.windowId,
      horizon,
      sealVersion: payload.horizon ? 2 : 1,
      pubkey: event.pubkey.toLowerCase(),
      commitment: payload.commitment.toLowerCase(),
      commitEvent: event,
      committedAt: now.toISOString(),
      ...(timelock ? { timelockRound: timelock.round, timelockCiphertext: timelock.ciphertext } : {}),
    };
    store.guesses.push(stored);
    return stored;
  });
}

export async function acceptReveal(dataDir: string, now: Date, signed: NostrEvent): Promise<StoredGuess> {
  const event = cleanGuessEvent(signed);
  const payload = parseRevealEvent(event);
  const horizon: HorizonId = payload.horizon ?? "1d";
  const { lockAt, settleAt } = horizonTimes(payload.windowId, horizon, now);
  const phase = phaseForWindow(payload.windowId, now, settleAt, lockAt);
  if (phase === "commit") throw new GuessError("reveal opens after the 9:00 AM Eastern lock", 409);
  if (phase === "settled") throw new GuessError("this window is already settled; unrevealed guesses count as misses", 409);

  return updateGuessStore(dataDir, async (store) => {
    const existing = findGuess(store, payload.windowId, event.pubkey, horizon);
    if (!existing) throw new GuessError("no sealed commitment for this key, window and horizon", 404);
    if (existing.revealedAt) throw new GuessError("this guess is already revealed", 409);
    const version2 = existing.sealVersion === 2;
    if (version2 !== Boolean(payload.horizon) || (!version2 && payload.confidence)) {
      throw new GuessError("reveal does not match the sealed commitment's format", 409);
    }
    const seal: SealInput = {
      windowId: payload.windowId,
      pubkey: event.pubkey,
      guess: payload.guess,
      secret: payload.secret,
      ...(version2 ? { horizon, confidence: payload.confidence } : {}),
    };
    const matches = await revealMatchesCommitment({ ...seal, commitment: existing.commitment });
    if (!matches) {
      throw new GuessError("reveal does not match the sealed commitment; a changed guess is detectable", 409);
    }
    existing.guess = payload.guess;
    if (payload.confidence) existing.confidence = payload.confidence;
    existing.secret = payload.secret.toLowerCase();
    existing.revealEvent = event;
    existing.revealedAt = now.toISOString();
    return existing;
  });
}

function checkPubkey(pubkey: string): string {
  const key = pubkey.toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(key)) throw new GuessError("pubkey must be 32-byte hex");
  return key;
}

/** A key's public profile: score by horizon, streaks, the beat-the-bot badge, and recent guesses. */
export async function guessProfile(dataDir: string, pubkey: string, now: Date, predictions: StoredPrediction[]) {
  const key = checkPubkey(pubkey);
  const store = await loadGuessStore(dataDir);
  const mine = store.guesses
    .filter((guess) => guess.pubkey === key)
    .sort((a, b) => b.windowId.localeCompare(a.windowId))
    .slice(0, MAX_LISTED_GUESSES);
  return {
    ...buildProfile(store.guesses, predictions, key),
    guesses: mine.map((guess) => publicGuess(guess, now)),
  };
}

export async function exportTrackRecord(dataDir: string, pubkey: string, now: Date) {
  const key = checkPubkey(pubkey);
  const store = await loadGuessStore(dataDir);
  const guesses = store.guesses.filter((guess) => guess.pubkey === key);
  return {
    app: "bitcoinupordown",
    pubkey: key,
    exportedAt: now.toISOString(),
    record: summarizeKey(store.guesses, key),
    guesses: guesses.map((guess) => publicGuess(guess, now)),
    verify:
      "Check each Nostr signature, then hash the seal and compare it with the published commitment. Version 1 seals cover windowId+pubkey+guess+secret; version 2 adds horizon and confidence.",
  };
}

export async function verifyPublishedReveal(input: SealInput & { commitment: string }): Promise<{ ok: boolean; expected: string }> {
  const expected = await hashGuess(input);
  return { ok: expected === input.commitment.toLowerCase(), expected };
}
