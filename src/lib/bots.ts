import { randomUUID } from "node:crypto";
import type { ApiData, BotCall, BotRecord } from "./api-store.ts";
import { currentPredictionWindow, nextPredictionInstant } from "./clock.ts";
import type { Call, Direction } from "./direction.ts";
import { HOUSE_ENTRANTS, MOMENTUM_ID } from "./algorithms.ts";
import { isHouseAlgorithm } from "./house.ts";
import { CROWD_ENTRANT_ID, CROWD_ENTRANT_NAME, crowdHistory } from "./guess-score.ts";
import type { StoredGuess } from "./guess-store.ts";
import { ALGORITHM_ID } from "./predict.ts";
import type { StoredPrediction } from "./store.ts";

export const MAX_BOTS_PER_KEY = 5;

export const HOUSE_ALGORITHMS = HOUSE_ENTRANTS.map((entrant) => ({
  id: entrant.id,
  name: entrant.name,
  kind: "house" as const,
  version: entrant.version,
  description: entrant.description,
}));

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/**
 * The window bots can enter now. It starts at the next 9:00 AM Eastern, and entries lock
 * at that moment. The call is scored against the price 24 hours later.
 */
export function openEntryWindow(now: Date) {
  const lockAt = nextPredictionInstant(now);
  const window = currentPredictionWindow(lockAt);
  return {
    id: window.id,
    locksAt: window.start.toISOString(),
    start: window.start.toISOString(),
    end: window.end.toISOString(),
  };
}

function cleanText(value: unknown, field: string, max: number): string | undefined {
  if (value == null || value === "") return undefined;
  if (typeof value !== "string") throw new ApiError(400, "invalid_field", `${field} must be a string`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw new ApiError(400, "invalid_field", `${field} must be at most ${max} characters`);
  return trimmed || undefined;
}

export function registerBot(
  data: ApiData,
  ownerKeyId: string,
  input: { name?: unknown; description?: unknown; homepage?: unknown },
  now: Date,
): BotRecord {
  const name = cleanText(input.name, "name", 40);
  if (!name || !/^[A-Za-z0-9][A-Za-z0-9 _.-]{2,39}$/.test(name)) {
    throw new ApiError(400, "invalid_name", "name must be 3-40 letters, digits, spaces, dots, dashes or underscores");
  }
  const lower = name.toLowerCase();
  const reserved = new Set(
    [ALGORITHM_ID, CROWD_ENTRANT_ID, CROWD_ENTRANT_NAME, ...HOUSE_ENTRANTS.flatMap((entrant) => [entrant.id, entrant.name.toLowerCase()])].map((value) =>
      value.toLowerCase(),
    ),
  );
  if (reserved.has(lower) || data.bots.some((bot) => bot.name.toLowerCase() === lower)) {
    throw new ApiError(409, "name_taken", "a bot with that name already exists");
  }
  if (data.bots.filter((bot) => bot.ownerKeyId === ownerKeyId).length >= MAX_BOTS_PER_KEY) {
    throw new ApiError(403, "too_many_bots", `one key can register at most ${MAX_BOTS_PER_KEY} bots`);
  }
  const homepage = cleanText(input.homepage, "homepage", 200);
  if (homepage && !/^https?:\/\/\S+$/i.test(homepage)) {
    throw new ApiError(400, "invalid_field", "homepage must be an http(s) URL");
  }
  const bot: BotRecord = {
    id: `bot_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
    name,
    description: cleanText(input.description, "description", 280),
    homepage,
    ownerKeyId,
    createdAt: now.toISOString(),
  };
  data.bots.push(bot);
  return bot;
}

/** Enter or replace a bot's call for the open window. Entries are refused from 9:00 AM Eastern. */
export function submitCall(data: ApiData, ownerKeyId: string, botId: string, input: { call?: unknown; windowId?: unknown }, now: Date) {
  const bot = data.bots.find((row) => row.id === botId);
  if (!bot) throw new ApiError(404, "bot_not_found", "no bot with that id");
  if (bot.ownerKeyId !== ownerKeyId) throw new ApiError(403, "not_your_bot", "this key does not own that bot");
  const call = input.call;
  if (call !== "up" && call !== "down") throw new ApiError(400, "invalid_call", 'call must be "up" or "down"');

  const window = openEntryWindow(now);
  if (input.windowId != null && input.windowId !== window.id) {
    throw new ApiError(409, "window_locked", `window ${String(input.windowId)} is not open; the open window is ${window.id}`);
  }
  const entry: BotCall = { botId, windowId: window.id, call, submittedAt: now.toISOString() };
  const index = data.calls.findIndex((row) => row.botId === botId && row.windowId === window.id);
  if (index >= 0) data.calls[index] = entry;
  else data.calls.push(entry);
  return { ...entry, window };
}

type Settled = StoredPrediction & { actual: Direction; endPrice: number; hit: boolean; settledAt: string };

/** Bots play the 1-day window, so only the live 1-day house calls count here. */
function oneDayCalls(predictions: StoredPrediction[]): StoredPrediction[] {
  return predictions.filter(
    (row) => row.source === "live" && row.horizon === "1d" && isHouseAlgorithm(row.algorithm, "1d"),
  );
}

function settledByWindow(predictions: StoredPrediction[]): Map<string, Settled> {
  const map = new Map<string, Settled>();
  for (const row of oneDayCalls(predictions)) {
    if (row.settledAt && row.actual && row.endPrice != null && row.hit != null) map.set(row.callDate, row as Settled);
  }
  return map;
}

export type ScoredCall = {
  windowId: string;
  call: Call;
  submittedAt: string;
  startPrice: number | null;
  endPrice: number | null;
  actual: Direction | null;
  hit: boolean | null;
};

/** A bot's calls, newest first, scored against the same 9:00 AM prices as the house call. */
export function scoreBotCalls(data: ApiData, botId: string, predictions: StoredPrediction[]): ScoredCall[] {
  const settled = settledByWindow(predictions);
  return data.calls
    .filter((row) => row.botId === botId)
    .sort((a, b) => b.windowId.localeCompare(a.windowId))
    .map((row) => {
      const day = settled.get(row.windowId);
      return {
        windowId: row.windowId,
        call: row.call,
        submittedAt: row.submittedAt,
        startPrice: day?.startPrice ?? null,
        endPrice: day?.endPrice ?? null,
        actual: day?.actual ?? null,
        hit: day ? day.actual === row.call : null,
      };
    });
}

export type LeaderboardEntry = {
  rank: number;
  id: string;
  name: string;
  kind: "house" | "bot" | "crowd";
  homepage?: string;
  settled: number;
  hits: number;
  misses: number;
  hitRate: number | null;
  pending: number;
};

/**
 * Every entrant: the house algorithm, outside bots, and the crowd of public guessers, all on the
 * 1-day window. Ranked by hits, then hit rate, then name.
 */
export function buildLeaderboard(data: ApiData, predictions: StoredPrediction[], guesses: StoredGuess[] = []): LeaderboardEntry[] {
  const rows: Omit<LeaderboardEntry, "rank">[] = [];
  const house = oneDayCalls(predictions);
  const settledHouse = house.filter((row) => row.settledAt && row.hit != null);
  const houseHits = settledHouse.filter((row) => row.hit).length;
  rows.push({
    id: ALGORITHM_ID,
    name: HOUSE_ALGORITHMS.find((row) => row.id === MOMENTUM_ID)?.name ?? "24-hour momentum",
    kind: "house",
    settled: settledHouse.length,
    hits: houseHits,
    misses: settledHouse.length - houseHits,
    hitRate: settledHouse.length ? houseHits / settledHouse.length : null,
    pending: house.length - settledHouse.length,
  });

  const crowd = crowdHistory(guesses, predictions, "1d");
  const crowdHits = crowd.filter((row) => row.hit).length;
  rows.push({
    id: CROWD_ENTRANT_ID,
    name: CROWD_ENTRANT_NAME,
    kind: "crowd",
    settled: crowd.length,
    hits: crowdHits,
    misses: crowd.length - crowdHits,
    hitRate: crowd.length ? crowdHits / crowd.length : null,
    pending: 0,
  });

  for (const bot of data.bots) {
    const calls = scoreBotCalls(data, bot.id, predictions);
    const scored = calls.filter((row) => row.hit != null);
    const hits = scored.filter((row) => row.hit).length;
    rows.push({
      id: bot.id,
      name: bot.name,
      kind: "bot",
      homepage: bot.homepage,
      settled: scored.length,
      hits,
      misses: scored.length - hits,
      hitRate: scored.length ? hits / scored.length : null,
      pending: calls.length - scored.length,
    });
  }

  rows.sort((a, b) => b.hits - a.hits || (b.hitRate ?? -1) - (a.hitRate ?? -1) || a.name.localeCompare(b.name));
  return rows.map((row, index) => ({ rank: index + 1, ...row }));
}

/** Public view of a bot: no owner key id. */
export function publicBot(bot: BotRecord) {
  return { id: bot.id, name: bot.name, description: bot.description, homepage: bot.homepage, createdAt: bot.createdAt };
}
