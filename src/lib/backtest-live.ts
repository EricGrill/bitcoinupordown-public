import { BACKTEST_END, BACKTEST_START, backtestHorizons, type BacktestHorizonScore } from "./backtest.ts";
import type { HorizonId } from "./horizons.ts";
import { fetchCoinbaseDailyCloses } from "./prices.ts";

type Cache = { expires: number; scores: Record<HorizonId, BacktestHorizonScore> };
let cache: Cache | null = null;

function utcDaysBefore(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day - days)).toISOString().slice(0, 10);
}

export async function loadBacktestScores(now = Date.now()): Promise<Record<HorizonId, BacktestHorizonScore>> {
  if (cache && cache.expires > now) return cache.scores;
  const closes = await fetchCoinbaseDailyCloses(utcDaysBefore(BACKTEST_START, 365), BACKTEST_END);
  const scores = backtestHorizons(closes);
  cache = { expires: now + 6 * 60 * 60 * 1000, scores };
  return scores;
}
