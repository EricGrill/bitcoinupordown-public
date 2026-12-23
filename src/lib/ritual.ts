import { isBeforeDailyLock, msUntilNextLock, nextPredictionInstant } from "./clock.ts";
import { commitRound, horizonTimes } from "./guess-window.ts";
import type { HorizonId } from "./horizons.ts";

export const BROWSER_KEY_STORAGE = "bitcoinupordown.nostr.sk";

/** Sent by the guess panel so the countdown panel updates at once. */
export const GUESS_SEALED_EVENT = "bitcoinupordown:guess-sealed";

export type RitualKind = "no-guess" | "waiting-settle" | "hit" | "miss" | "price-unavailable";

export type RitualGuess = {
  windowId: string;
  horizon?: HorizonId;
  pubkey: string;
  committedAt?: string;
  scoredAt?: string;
  hit?: boolean;
};

export type RitualHouseCall = {
  callDate: string;
  hit?: boolean;
  settledAt?: string;
};

export type RitualView = {
  kind: RitualKind;
  beforeLock: boolean;
  guessed: boolean;
  lockAt: string;
  countdownMs: number;
  headline: string;
  detail: string;
};

export function personalResultLine(youHit: boolean, botHit: boolean | null, streak: number): string {
  const you = youHit ? "You hit." : "You missed.";
  const bot = botHit == null ? "" : botHit ? " Bot hit." : " Bot missed.";
  return `${you}${bot} Streak: ${streak}.`;
}

function horizonOf(guess: RitualGuess): HorizonId {
  return guess.horizon ?? "1d";
}

function mine1d(guesses: RitualGuess[], pubkey: string | null): RitualGuess[] {
  if (!pubkey) return [];
  const key = pubkey.toLowerCase();
  return guesses.filter((guess) => guess.pubkey.toLowerCase() === key && horizonOf(guess) === "1d");
}

function settlementDue(guess: RitualGuess, now: Date): boolean {
  const { settleAt } = horizonTimes(guess.windowId, "1d", now);
  return now.getTime() >= settleAt.getTime();
}

export function ritualView(input: {
  now: Date;
  pubkey: string | null;
  guesses: RitualGuess[];
  house1d: RitualHouseCall[];
  priceAvailable: boolean;
  streak: number;
}): RitualView {
  const lockAt = nextPredictionInstant(input.now).toISOString();
  const countdownMs = msUntilNextLock(input.now);
  const beforeLock = isBeforeDailyLock(input.now);
  const openWindow = commitRound(input.now).windowId;
  const mine = mine1d(input.guesses, input.pubkey);
  const guessed = mine.some((guess) => guess.windowId === openWindow);
  const latestSettled = mine
    .filter((guess) => guess.scoredAt)
    .sort((a, b) => b.windowId.localeCompare(a.windowId))[0];
  const dueUnsettled = mine.filter((guess) => !guess.scoredAt && settlementDue(guess, input.now));
  const lockedOpen = mine.filter((guess) => !guess.scoredAt && guess.windowId !== openWindow);

  const base = { beforeLock, guessed, lockAt, countdownMs };

  if (!input.priceAvailable && dueUnsettled.length > 0) {
    return {
      ...base,
      kind: "price-unavailable",
      headline: "Price unavailable.",
      detail: "Yesterday's result cannot settle until the 9:00 AM Eastern price is available.",
    };
  }

  if (latestSettled) {
    const house = input.house1d.find((row) => row.callDate === latestSettled.windowId);
    const botHit = house?.hit ?? null;
    const kind: RitualKind = latestSettled.hit ? "hit" : "miss";
    return {
      ...base,
      kind,
      headline: personalResultLine(Boolean(latestSettled.hit), botHit, input.streak),
      detail: beforeLock
        ? guessed
          ? "You already guessed for the next 9:00 AM Eastern lock."
          : "No guess yet for the next 9:00 AM Eastern lock."
        : "Come back before 9:00 AM Eastern to guess again.",
    };
  }

  if (lockedOpen.length > 0 || dueUnsettled.length > 0) {
    return {
      ...base,
      kind: "waiting-settle",
      headline: "Waiting to settle.",
      detail: "Your locked 1-day guess settles at the next 9:00 AM Eastern.",
    };
  }

  return {
    ...base,
    kind: "no-guess",
    headline: guessed ? "You guessed. Waiting for the 9:00 AM Eastern lock." : "No guess yet.",
    detail: beforeLock
      ? "Guess before 9:00 AM Eastern. The countdown uses America/New_York, including daylight saving changes."
      : "The next guess locks at 9:00 AM Eastern tomorrow.",
  };
}
