import {
  CORE_ENTRANT_IDS,
  HOUSE_ENTRANTS,
  entrantIdFromStored,
  storedAlgorithmId,
  type EntrantForecast,
} from "./algorithms.ts";
import { HORIZONS, type HorizonId } from "./horizons.ts";
import type { CalibrationBucket } from "./calibration.ts";
import { summarizePerformance, type ScoreSummary, type SettledPrediction } from "./score.ts";
import type { StoredPrediction } from "./store.ts";
import type { WalkForwardScore } from "./walk-forward.ts";

export type HorizonScore = ScoreSummary & {
  sampleSize: number;
  alwaysUp: ScoreSummary["baseline"];
  gapToAlwaysUp: number | null;
  calibration?: CalibrationBucket[];
};

export type AlgorithmBoardRow = {
  id: string;
  version: number;
  name: string;
  description: string;
  optional?: boolean;
  today: Partial<Record<HorizonId, { probabilityUp: number; predicted: string; algorithm: string }>>;
  live: Record<HorizonId, HorizonScore>;
  backtest: Record<HorizonId, HorizonScore>;
};

function emptyScore(): HorizonScore {
  const summary = summarizePerformance([]);
  return {
    ...summary,
    sampleSize: 0,
    alwaysUp: summary.baseline,
    gapToAlwaysUp: null,
  };
}

function toHorizonScore(summary: ScoreSummary & { calibration?: CalibrationBucket[] }): HorizonScore {
  return {
    ...summary,
    sampleSize: summary.settled,
    alwaysUp: summary.baseline,
    gapToAlwaysUp:
      summary.hitRate == null || summary.baseline.hitRate == null ? null : summary.hitRate - summary.baseline.hitRate,
  };
}

function settledRows(predictions: StoredPrediction[], entrantId: string, horizon: HorizonId): SettledPrediction[] {
  return predictions.filter(
    (row): row is StoredPrediction & SettledPrediction =>
      row.source === "live" &&
      row.horizon === horizon &&
      entrantIdFromStored(row.algorithm) === entrantId &&
      Boolean(row.settledAt && row.actual && row.endPrice != null && row.hit != null),
  );
}

export function liveScoresForEntrant(
  predictions: StoredPrediction[],
  entrantId: string,
): Record<HorizonId, HorizonScore> {
  const scores = {} as Record<HorizonId, HorizonScore>;
  for (const horizon of HORIZONS) {
    scores[horizon.id] = toHorizonScore(summarizePerformance(settledRows(predictions, entrantId, horizon.id), "live"));
  }
  return scores;
}

export function emptyHorizonScores(): Record<HorizonId, HorizonScore> {
  return {
    "1d": emptyScore(),
    "7d": emptyScore(),
    "30d": emptyScore(),
    "365d": emptyScore(),
  };
}

export function buildAlgorithmBoard(input: {
  predictions: StoredPrediction[];
  callDate: string;
  backtest?: Record<string, Record<HorizonId, WalkForwardScore | HorizonScore>>;
}): AlgorithmBoardRow[] {
  return HOUSE_ENTRANTS.map((spec) => {
    const today: AlgorithmBoardRow["today"] = {};
    for (const horizon of HORIZONS) {
      const stored = storedAlgorithmId(spec.id, horizon.id);
      const row = input.predictions.find(
        (prediction) =>
          prediction.source === "live" &&
          prediction.callDate === input.callDate &&
          prediction.horizon === horizon.id &&
          prediction.algorithm === stored,
      );
      if (row) {
        today[horizon.id] = {
          probabilityUp: row.probabilityUp,
          predicted: row.predicted,
          algorithm: row.algorithm,
        };
      }
    }
    const live = liveScoresForEntrant(input.predictions, spec.id);
    const backtest = emptyHorizonScores();
    const source = input.backtest?.[spec.id];
    if (source) {
      for (const horizon of HORIZONS) {
        backtest[horizon.id] = toHorizonScore(source[horizon.id]);
      }
    }
    return { ...spec, today, live, backtest };
  }).filter((row) => !row.optional || Object.keys(row.today).length > 0 || row.live["1d"].sampleSize > 0);
}

export function publishedCoreEntrants(predictions: StoredPrediction[], callDate: string): string[] {
  return CORE_ENTRANT_IDS.filter((id) =>
    HORIZONS.every((horizon) =>
      predictions.some(
        (row) =>
          row.source === "live" &&
          row.callDate === callDate &&
          row.horizon === horizon.id &&
          row.algorithm === storedAlgorithmId(id, horizon.id),
      ),
    ),
  );
}

export function forecastsForDate(forecasts: EntrantForecast[], horizon: HorizonId) {
  return forecasts.map((forecast) => ({
    id: forecast.id,
    algorithm: storedAlgorithmId(forecast.id, horizon),
    probabilityUp: forecast.probabilities[horizon],
  }));
}
