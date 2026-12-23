import { directionFromPrices, type Call, type Direction } from "./direction.ts";
import type { HorizonId } from "./horizons.ts";

export type SettledPrediction = {
  id: string;
  predicted: Call;
  actual: Direction;
  hit: boolean;
  startPrice: number;
  endPrice: number;
  probabilityUp?: number;
  horizon?: HorizonId;
  source?: "live" | "backtest";
};

export type ScoreSummary = {
  source?: "live" | "backtest";
  settled: number;
  hits: number;
  misses: number;
  hitRate: number | null;
  brier: number | null;
  baseline: {
    hitRate: number | null;
    brier: number | null;
  };
};

export function scorePrediction(input: {
  predicted: Call;
  startPrice: number;
  endPrice: number;
}): { actual: Direction; hit: boolean } {
  const actual = directionFromPrices(input.startPrice, input.endPrice);
  return { actual, hit: actual === input.predicted };
}

function probabilityUpOf(row: SettledPrediction): number {
  if (row.probabilityUp != null) return row.probabilityUp;
  return row.predicted === "up" ? 1 : 0;
}

function outcomeUp(row: SettledPrediction): number {
  return row.actual === "up" ? 1 : 0;
}

export function summarizePerformance(rows: SettledPrediction[], source?: "live" | "backtest"): ScoreSummary {
  const settled = rows.length;
  const hits = rows.filter((row) => row.hit).length;
  const misses = settled - hits;
  if (settled === 0) {
    return {
      source,
      settled: 0,
      hits: 0,
      misses: 0,
      hitRate: null,
      brier: null,
      baseline: { hitRate: null, brier: null },
    };
  }
  const brier =
    rows.reduce((sum, row) => {
      const error = probabilityUpOf(row) - outcomeUp(row);
      return sum + error * error;
    }, 0) / settled;
  const alwaysUpHits = rows.filter((row) => row.actual === "up").length;
  const baselineBrier =
    rows.reduce((sum, row) => {
      const error = 1 - outcomeUp(row);
      return sum + error * error;
    }, 0) / settled;
  return {
    source,
    settled,
    hits,
    misses,
    hitRate: hits / settled,
    brier,
    baseline: {
      hitRate: alwaysUpHits / settled,
      brier: baselineBrier,
    },
  };
}

export function summarizeLiveAndBacktest(input: {
  live: SettledPrediction[];
  backtest: SettledPrediction[];
}): { live: ScoreSummary; backtest: ScoreSummary } {
  return {
    live: summarizePerformance(
      input.live.filter((row) => row.source !== "backtest"),
      "live",
    ),
    backtest: summarizePerformance(
      input.backtest.filter((row) => row.source !== "live"),
      "backtest",
    ),
  };
}
