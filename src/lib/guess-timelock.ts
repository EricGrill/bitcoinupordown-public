import type { Event as NostrEvent } from "nostr-tools/pure";
import { GuessError } from "./guess-error.ts";
import { acceptReveal } from "./guess-service.ts";
import { findGuess, guessHorizon, loadGuessStore, type StoredGuess } from "./guess-store.ts";
import { horizonTimes } from "./guess-window.ts";
import type { HorizonId } from "./horizons.ts";
import { roundAtOrAfter, roundPublishTime } from "./drand-round.ts";

export { roundAtOrAfter };

export const MAX_TIMELOCK_CIPHERTEXT = 16_384;

export type TimelockBlob = {
  round: number;
  ciphertext: string;
};

export type TimelockDecrypt = (ciphertext: string, round: number) => Promise<string>;

export type OpenTimelockResult = {
  opened: number;
  failed: number;
  pending: number;
};

export function parseTimelock(value: unknown): TimelockBlob | undefined {
  if (value == null) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new GuessError("time-lock payload must be an object");
  }
  const round = (value as { round?: unknown }).round;
  const ciphertext = (value as { ciphertext?: unknown }).ciphertext;
  if (!Number.isInteger(round) || (round as number) < 1) {
    throw new GuessError("time-lock round must be a positive integer");
  }
  if (typeof ciphertext !== "string" || ciphertext.length < 16 || ciphertext.length > MAX_TIMELOCK_CIPHERTEXT) {
    throw new GuessError("time-lock ciphertext is missing or too large");
  }
  if (/"guess"\s*:/.test(ciphertext) || /"secret"\s*:/.test(ciphertext)) {
    throw new GuessError("time-lock ciphertext must not include the plain guess or secret");
  }
  return { round: round as number, ciphertext };
}

export function assertTimelockRound(windowId: string, horizon: HorizonId, round: number, now: Date): void {
  const { lockAt, settleAt } = horizonTimes(windowId, horizon, now);
  const earliest = roundAtOrAfter(lockAt);
  if (round < earliest) {
    throw new GuessError("time-lock round must be at or after the 9:00 AM Eastern lock");
  }
  if (roundPublishTime(round) >= settleAt.getTime()) {
    throw new GuessError("time-lock round must open before this guess settles");
  }
}

const DECRYPT_TIMEOUT_MS = 10_000;
/** One pass stops starting new decrypts after this long, so an outage never holds up the scheduler. */
const PASS_BUDGET_MS = 20_000;
/** Failures retried on every pass before the waits start to grow. */
const FREE_RETRIES = 3;
const MAX_BACKOFF_MS = 15 * 60_000;

let drandClient: ReturnType<typeof import("tlock-js").mainnetClient> | null = null;

export async function decryptWithDrand(ciphertext: string): Promise<string> {
  const { mainnetClient, timelockDecrypt } = await import("tlock-js");
  drandClient ??= mainnetClient();
  let timer: NodeJS.Timeout | undefined;
  try {
    const plain = await Promise.race([
      timelockDecrypt(ciphertext, drandClient),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("the time-lock network did not answer in time")), DECRYPT_TIMEOUT_MS);
      }),
    ]);
    return plain.toString("utf8");
  } catch (error) {
    drandClient = null;
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** Repeated failures, kept in memory. A broken payload must not use up every pass until it settles. */
const failures = new Map<string, { count: number; retryAt: number }>();

function failureKey(guess: StoredGuess): string {
  return `${guess.windowId}:${guessHorizon(guess)}:${guess.commitment}`;
}

function noteFailure(guess: StoredGuess, now: Date): void {
  const count = (failures.get(failureKey(guess))?.count ?? 0) + 1;
  const wait = count < FREE_RETRIES ? 0 : Math.min(MAX_BACKOFF_MS, 60_000 * 2 ** (count - FREE_RETRIES));
  failures.set(failureKey(guess), { count, retryAt: now.getTime() + wait });
}

function pendingTimelock(guess: StoredGuess): boolean {
  return Boolean(guess.timelockCiphertext) && !guess.revealedAt && !guess.scoredAt;
}

async function openedEvent(ciphertext: string, round: number, decrypt: TimelockDecrypt): Promise<NostrEvent> {
  const plain = await decrypt(ciphertext, round);
  let parsed: unknown;
  try {
    parsed = JSON.parse(plain);
  } catch {
    throw new GuessError("opened reveal is not valid JSON");
  }
  if (!parsed || typeof parsed !== "object") throw new GuessError("opened reveal is not a signed event");
  return parsed as NostrEvent;
}

/** Open one stored time-lock. Fails before the lock without calling the network. */
export async function openGuessTimelock(
  dataDir: string,
  now: Date,
  pubkey: string,
  windowId: string,
  horizon: HorizonId,
  decrypt: TimelockDecrypt = decryptWithDrand,
): Promise<StoredGuess> {
  const store = await loadGuessStore(dataDir);
  const guess = findGuess(store, windowId, pubkey, horizon);
  if (!guess) throw new GuessError("no sealed commitment for this key, window and horizon", 404);
  if (guess.revealedAt) throw new GuessError("this guess is already revealed", 409);
  if (!guess.timelockCiphertext || guess.timelockRound == null) {
    throw new GuessError("this guess has no time-locked reveal", 404);
  }
  const { lockAt, settleAt } = horizonTimes(guess.windowId, guessHorizon(guess), now);
  if (now.getTime() < lockAt.getTime()) {
    throw new GuessError("reveal opens after the 9:00 AM Eastern lock", 409);
  }
  if (now.getTime() >= settleAt.getTime()) {
    throw new GuessError("this window is already settled; unrevealed guesses count as misses", 409);
  }
  const event = await openedEvent(guess.timelockCiphertext, guess.timelockRound, decrypt);
  return acceptReveal(dataDir, now, event);
}

/**
 * Open every due time-lock. A network outage leaves the guess sealed so the next run can retry.
 * Guesses already past settlement are left alone; unrevealed ones still count as misses.
 */
export async function openDueTimelocks(
  dataDir: string,
  now: Date,
  decrypt: TimelockDecrypt = decryptWithDrand,
): Promise<OpenTimelockResult> {
  const store = await loadGuessStore(dataDir);
  const due = store.guesses.filter(pendingTimelock);
  let opened = 0;
  let failed = 0;
  let pending = 0;
  const startedAt = Date.now();
  for (const guess of due) {
    const horizon = guessHorizon(guess);
    const { lockAt, settleAt } = horizonTimes(guess.windowId, horizon, now);
    if (now.getTime() < lockAt.getTime() || now.getTime() >= settleAt.getTime()) {
      if (now.getTime() < settleAt.getTime()) pending += 1;
      continue;
    }
    if ((failures.get(failureKey(guess))?.retryAt ?? 0) > now.getTime() || Date.now() - startedAt > PASS_BUDGET_MS) {
      pending += 1;
      continue;
    }
    try {
      await openGuessTimelock(dataDir, now, guess.pubkey, guess.windowId, horizon, decrypt);
      failures.delete(failureKey(guess));
      opened += 1;
    } catch (error) {
      noteFailure(guess, now);
      failed += 1;
      pending += 1;
      console.error("time-lock reveal failed", guess.windowId, horizon, guess.pubkey.slice(0, 12), error);
    }
  }
  return { opened, failed, pending };
}

/** Guesses past their lock that still need opening. Ones waiting for the lock are opened by the 9:00 AM run. */
export async function dueTimelockCount(dataDir: string, now: Date): Promise<number> {
  const store = await loadGuessStore(dataDir);
  return store.guesses.filter((guess) => {
    if (!pendingTimelock(guess)) return false;
    const { lockAt, settleAt } = horizonTimes(guess.windowId, guessHorizon(guess), now);
    return now.getTime() >= lockAt.getTime() && now.getTime() < settleAt.getTime();
  }).length;
}

