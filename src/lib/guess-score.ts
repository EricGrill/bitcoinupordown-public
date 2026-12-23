import type { Call, Direction } from "./direction.ts";
import { guessProbabilityUp, MIN_SETTLED_FOR_RANK } from "./guess-protocol.ts";
import { guessHorizon, updateGuessStore, type StoredGuess } from "./guess-store.ts";
import { HORIZONS, type HorizonId } from "./horizons.ts";
import { houseLiveCalls } from "./house.ts";
import type { StoredPrediction } from "./store.ts";

export const CROWD_ENTRANT_ID = "crowd";
export const CROWD_ENTRANT_NAME = "The crowd";

export type RankedKey = {
  pubkey: string;
  settled: number;
  hits: number;
  misses: number;
  hitRate: number;
};

export function scoreGuessAgainstActual(guess: StoredGuess, actual: Direction): StoredGuess {
  if (!guess.revealedAt || !guess.guess) {
    return { ...guess, hit: false, actual, unrevealed: true };
  }
  return { ...guess, hit: actual === guess.guess, actual, unrevealed: false };
}

/** Score every unscored guess for one window and horizon. Older guesses without a horizon are 1-day guesses. */
export async function scoreGuessesForWindow(
  dataDir: string,
  windowId: string,
  actual: Direction,
  scoredAt: string,
  horizon: HorizonId = "1d",
): Promise<StoredGuess[]> {
  return updateGuessStore(dataDir, (store) => {
    const due = store.guesses.filter(
      (guess) => guess.windowId === windowId && guessHorizon(guess) === horizon && !guess.scoredAt,
    );
    for (const guess of due) Object.assign(guess, scoreGuessAgainstActual(guess, actual), { scoredAt });
    return due;
  });
}

function settledFor(guesses: StoredGuess[], pubkey: string, horizon?: HorizonId): StoredGuess[] {
  return guesses.filter(
    (guess) => guess.pubkey === pubkey && guess.scoredAt && (!horizon || guessHorizon(guess) === horizon),
  );
}

export function summarizeKey(guesses: StoredGuess[], pubkey: string, horizon?: HorizonId): RankedKey {
  const settled = settledFor(guesses, pubkey, horizon);
  const hits = settled.filter((guess) => guess.hit).length;
  return {
    pubkey,
    settled: settled.length,
    hits,
    misses: settled.length - hits,
    hitRate: settled.length === 0 ? 0 : hits / settled.length,
  };
}

/** Keys with at least `minSettled` settled guesses, best first. Nobody is ranked before that. */
export function rankedKeys(guesses: StoredGuess[], minSettled = MIN_SETTLED_FOR_RANK, horizon?: HorizonId): RankedKey[] {
  const pubkeys = [...new Set(guesses.map((guess) => guess.pubkey))];
  return pubkeys
    .map((pubkey) => summarizeKey(guesses, pubkey, horizon))
    .filter((row) => row.settled >= minSettled)
    .sort((a, b) => b.hitRate - a.hitRate || b.settled - a.settled || a.pubkey.localeCompare(b.pubkey));
}

export function weightedCrowdGuess(
  guesses: StoredGuess[],
  windowId: string,
  minSettled = MIN_SETTLED_FOR_RANK,
): { windowId: string; upWeight: number; downWeight: number; call: "up" | "down" | null; rankedKeys: number } {
  const ranked = new Map(rankedKeys(guesses, minSettled).map((row) => [row.pubkey, row]));
  let upWeight = 0;
  let downWeight = 0;
  for (const guess of guesses) {
    if (guess.windowId !== windowId || guessHorizon(guess) !== "1d" || !guess.guess || guess.unrevealed) continue;
    const record = ranked.get(guess.pubkey);
    if (!record) continue;
    if (guess.guess === "up") upWeight += record.hitRate;
    else downWeight += record.hitRate;
  }
  const call = upWeight === downWeight ? null : upWeight > downWeight ? "up" : "down";
  return { windowId, upWeight, downWeight, call, rankedKeys: ranked.size };
}

export type CrowdCall = {
  windowId: string;
  horizon: HorizonId;
  /** Revealed guesses that make up the average. Sealed or unrevealed guesses are not counted. */
  guesses: number;
  up: number;
  down: number;
  /** Plain average of each guess's chance of up, from its confidence. One key, one vote. */
  probabilityUp: number | null;
  call: Call | null;
};

/** The crowd's average for one window and horizon, from revealed guesses only. */
export function crowdCall(guesses: StoredGuess[], windowId: string, horizon: HorizonId): CrowdCall {
  const revealed = guesses.filter(
    (guess) =>
      guess.windowId === windowId && guessHorizon(guess) === horizon && guess.guess && guess.revealedAt && !guess.unrevealed,
  );
  const up = revealed.filter((guess) => guess.guess === "up").length;
  const probabilityUp = revealed.length
    ? revealed.reduce((sum, guess) => sum + guessProbabilityUp(guess.guess as Call, guess.confidence), 0) / revealed.length
    : null;
  const call = probabilityUp == null || probabilityUp === 0.5 ? null : probabilityUp > 0.5 ? "up" : "down";
  return { windowId, horizon, guesses: revealed.length, up, down: revealed.length - up, probabilityUp, call };
}

export type EntrantRecord = {
  settled: number;
  hits: number;
  misses: number;
  hitRate: number | null;
};

export type CrowdSettled = CrowdCall & { actual: Direction; hit: boolean };

function liveSettled(predictions: StoredPrediction[], horizon: HorizonId): StoredPrediction[] {
  // One row per window: the other algorithms' calls would count the same crowd guess again.
  return houseLiveCalls(predictions).filter(
    (row) => row.horizon === horizon && row.settledAt && row.actual && row.hit != null,
  );
}

function record(hits: number, settled: number): EntrantRecord {
  return { settled, hits, misses: settled - hits, hitRate: settled ? hits / settled : null };
}

/** Every settled window where the crowd made a call, scored against the same 9:00 AM prices as the house. */
export function crowdHistory(guesses: StoredGuess[], predictions: StoredPrediction[], horizon: HorizonId): CrowdSettled[] {
  return liveSettled(predictions, horizon)
    .map((row) => ({ ...crowdCall(guesses, row.callDate, horizon), actual: row.actual as Direction }))
    .filter((row) => row.call != null)
    .map((row) => ({ ...row, hit: row.actual === row.call }))
    .sort((a, b) => b.windowId.localeCompare(a.windowId));
}

export function crowdRecord(guesses: StoredGuess[], predictions: StoredPrediction[], horizon: HorizonId): EntrantRecord {
  const history = crowdHistory(guesses, predictions, horizon);
  return record(history.filter((row) => row.hit).length, history.length);
}

export type HorizonScore = EntrantRecord & {
  horizon: HorizonId;
  /** Mean squared error of the stated confidence; lower is better. Null until something settles. */
  brier: number | null;
  /** Windows where this key and the house both have a settled call. */
  headToHead: { windows: number; yourHits: number; botHits: number };
};

export type Profile = {
  pubkey: string;
  total: EntrantRecord;
  byHorizon: HorizonScore[];
  streak: { current: number; best: number };
  ranked: boolean;
  minSettledForRank: number;
  beatTheBot: boolean;
};

function settleOrder(guess: StoredGuess): string {
  return `${guess.scoredAt ?? ""}|${guess.windowId}|${guessHorizon(guess)}`;
}

/** Consecutive hits in settlement order. A miss, including an unrevealed guess, ends the streak. */
export function streaks(settled: StoredGuess[]): { current: number; best: number } {
  let current = 0;
  let best = 0;
  for (const guess of settled.slice().sort((a, b) => settleOrder(a).localeCompare(settleOrder(b)))) {
    current = guess.hit ? current + 1 : 0;
    best = Math.max(best, current);
  }
  return { current, best };
}

/**
 * A key's public profile: score by horizon, hit streaks, and the "beat the bot" badge.
 * The badge needs the ranking minimum and more hits than the house on the same windows.
 */
export function buildProfile(guesses: StoredGuess[], predictions: StoredPrediction[], pubkey: string): Profile {
  const key = pubkey.toLowerCase();
  const settled = settledFor(guesses, key);
  const house = new Map(
    houseLiveCalls(predictions)
      .filter((row) => row.settledAt && row.hit != null)
      .map((row) => [`${row.callDate}:${row.horizon}`, row]),
  );
  let h2hWindows = 0;
  let h2hYou = 0;
  let h2hBot = 0;
  const byHorizon = HORIZONS.map((horizon): HorizonScore => {
    const rows = settled.filter((guess) => guessHorizon(guess) === horizon.id);
    const hits = rows.filter((guess) => guess.hit).length;
    const brierRows = rows.filter((guess) => guess.actual);
    const brier = brierRows.length
      ? brierRows.reduce((sum, guess) => {
          // An unrevealed guess is scored as a confident miss.
          const p = guess.guess && !guess.unrevealed ? guessProbabilityUp(guess.guess, guess.confidence) : guess.actual === "up" ? 0 : 1;
          const outcome = guess.actual === "up" ? 1 : 0;
          return sum + (p - outcome) ** 2;
        }, 0) / brierRows.length
      : null;
    const headToHead = { windows: 0, yourHits: 0, botHits: 0 };
    for (const guess of rows) {
      const bot = house.get(`${guess.windowId}:${horizon.id}`);
      if (!bot) continue;
      headToHead.windows += 1;
      if (guess.hit) headToHead.yourHits += 1;
      if (bot.hit) headToHead.botHits += 1;
    }
    h2hWindows += headToHead.windows;
    h2hYou += headToHead.yourHits;
    h2hBot += headToHead.botHits;
    return { horizon: horizon.id, ...record(hits, rows.length), brier, headToHead };
  });
  const total = record(settled.filter((guess) => guess.hit).length, settled.length);
  const ranked = total.settled >= MIN_SETTLED_FOR_RANK;
  return {
    pubkey: key,
    total,
    byHorizon,
    streak: streaks(settled),
    ranked,
    minSettledForRank: MIN_SETTLED_FOR_RANK,
    beatTheBot: ranked && h2hWindows >= MIN_SETTLED_FOR_RANK && h2hYou > h2hBot,
  };
}
