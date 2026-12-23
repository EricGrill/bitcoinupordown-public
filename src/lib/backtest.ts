import { percentChange } from "./direction.ts";
import { HORIZONS, type HorizonId } from "./horizons.ts";
import { predictNextDay, probabilityUpFromChange } from "./predict.ts";
import { scorePrediction, summarizePerformance, type ScoreSummary, type SettledPrediction } from "./score.ts";

export type DailyClose = {
  date: string;
  close: number;
};

export const BACKTEST_START = "2016-04-18";
export const BACKTEST_END = "2026-12-20";

export type BacktestHorizonScore = ScoreSummary & {
  source: "backtest";
  alwaysUp: ScoreSummary["baseline"];
};

function addUtcDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day + days));
  return shifted.toISOString().slice(0, 10);
}

export function backtestHorizons(
  closes: DailyClose[],
  horizonIds: HorizonId[] = HORIZONS.map((horizon) => horizon.id),
): Record<HorizonId, BacktestHorizonScore> {
  const byDate = new Map(closes.map((row) => [row.date, row.close]));
  const dates = closes.map((row) => row.date).sort();
  const result = {} as Record<HorizonId, BacktestHorizonScore>;

  for (const horizon of HORIZONS) {
    if (!horizonIds.includes(horizon.id)) continue;
    const settled: SettledPrediction[] = [];
    for (const date of dates) {
      if (date < BACKTEST_START || date > BACKTEST_END) continue;
      const priorDate = addUtcDays(date, -horizon.days);
      const endDate = addUtcDays(date, horizon.days);
      if (endDate > BACKTEST_END) continue;
      const startPrice = byDate.get(date);
      const priorPrice = byDate.get(priorDate);
      const endPrice = byDate.get(endDate);
      if (startPrice == null || priorPrice == null || endPrice == null) continue;
      const change24hPct = percentChange(priorPrice, startPrice);
      const predicted = predictNextDay(change24hPct);
      const scored = scorePrediction({ predicted, startPrice, endPrice });
      settled.push({
        id: `${date}:${horizon.id}`,
        predicted,
        actual: scored.actual,
        hit: scored.hit,
        startPrice,
        endPrice,
        probabilityUp: probabilityUpFromChange(change24hPct),
        horizon: horizon.id,
        source: "backtest",
      });
    }
    const summary = summarizePerformance(settled, "backtest");
    result[horizon.id] = { ...summary, source: "backtest", alwaysUp: summary.baseline };
  }

  for (const horizon of HORIZONS) {
    if (!result[horizon.id]) {
      const summary = summarizePerformance([], "backtest");
      result[horizon.id] = { ...summary, source: "backtest", alwaysUp: summary.baseline };
    }
  }
  return result;
}
