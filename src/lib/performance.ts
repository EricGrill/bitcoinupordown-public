import { HORIZONS, type HorizonId } from "./horizons.ts";
import { summarizePerformance, type ScoreSummary, type SettledPrediction } from "./score.ts";
import { houseLiveCalls } from "./house.ts";
import type { StoredPrediction } from "./store.ts";
import type { BacktestHorizonScore } from "./backtest.ts";

export type HorizonScores = Record<HorizonId, ScoreSummary>;

function settledLive(predictions: StoredPrediction[], horizon: HorizonId): SettledPrediction[] {
  return houseLiveCalls(predictions).filter(
    (row): row is StoredPrediction & SettledPrediction =>
      row.horizon === horizon && Boolean(row.settledAt && row.actual && row.endPrice != null && row.hit != null),
  );
}

export function liveScoresByHorizon(predictions: StoredPrediction[]): HorizonScores {
  const scores = {} as HorizonScores;
  for (const horizon of HORIZONS) {
    scores[horizon.id] = { ...summarizePerformance(settledLive(predictions, horizon.id), "live"), source: "live" };
  }
  return scores;
}

export function buildPerformancePayload(
  predictions: StoredPrediction[],
  backtest: Record<HorizonId, BacktestHorizonScore | ScoreSummary>,
) {
  const live = liveScoresByHorizon(predictions);
  const labeledBacktest = {} as Record<HorizonId, ScoreSummary>;
  for (const horizon of HORIZONS) {
    labeledBacktest[horizon.id] = { ...backtest[horizon.id], source: "backtest" };
  }
  return {
    live,
    backtest: labeledBacktest,
    history: houseLiveCalls(predictions).slice().reverse(),
  };
}
