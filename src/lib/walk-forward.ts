import {
  FADE_ID,
  prepareInput,
  runAlgorithms,
  storedAlgorithmId,
  trainMlWeights,
  type PriceSample,
} from "./algorithms.ts";
import { BACKTEST_END, BACKTEST_START, type DailyClose } from "./backtest.ts";
import { calibrationByDecile, type CalibrationBucket } from "./calibration.ts";
import { zonedTimeToUtc } from "./clock.ts";
import { HORIZONS, type HorizonId } from "./horizons.ts";
import { dvolAtOrBefore, type DvolPoint } from "./options-odds.ts";
import { scorePrediction, summarizePerformance, type ScoreSummary, type SettledPrediction } from "./score.ts";

export type WalkForwardScore = ScoreSummary & {
  source: "backtest";
  algorithm: string;
  alwaysUp: ScoreSummary["baseline"];
  gapToAlwaysUp: number | null;
  calibration: CalibrationBucket[];
};

function addUtcDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/**
 * The backtest uses each day's UTC close in place of that day's 9:00 AM Eastern price, for the start,
 * the lookback and the end alike. Stamping a close any later makes "1 day ago" read the close from two days ago.
 */
function closeAsNineAmPrice(date: string, close: number): PriceSample {
  const [year, month, day] = date.split("-").map(Number);
  return { at: zonedTimeToUtc(year, month, day, 9).getTime(), price: close };
}

export function historyFromCloses(closes: DailyClose[], asOfDate: string): PriceSample[] {
  return closes.filter((row) => row.date < asOfDate).map((row) => closeAsNineAmPrice(row.date, row.close));
}

/** Rows a forecast needs: the 365-day lookback plus a margin. Training still uses everything. */
const FORECAST_ROWS = 400;

/** Replays every day. Hands control back regularly so the web server keeps answering. */
export async function walkForwardBacktest(
  closes: DailyClose[],
  dvol: DvolPoint[] = [],
  horizonIds: HorizonId[] = HORIZONS.map((horizon) => horizon.id),
): Promise<Record<string, Record<HorizonId, WalkForwardScore>>> {
  const samples = closes.map((row) => closeAsNineAmPrice(row.date, row.close));
  const byDate = new Map(closes.map((row) => [row.date, row.close]));
  const byAlgo = new Map<string, Record<HorizonId, SettledPrediction[]>>();
  let mlWeights: Record<HorizonId, number[] | null> | undefined;
  let trainedOn = "";

  for (const [index, { date }] of closes.entries()) {
    if (index % 25 === 0) await new Promise((resolve) => setImmediate(resolve));
    if (date < BACKTEST_START || date > BACKTEST_END) continue;
    const startPrice = byDate.get(date);
    if (startPrice == null) continue;
    const [year, month, day] = date.split("-").map(Number);
    const asOf = zonedTimeToUtc(year, month, day, 9);
    // Retrain every 30 days on labels that have already settled; never on the test day or later.
    const train = !mlWeights || addUtcDays(trainedOn, 30) <= date;
    const history = samples.slice(train ? 0 : Math.max(0, index - FORECAST_ROWS), index);
    history.push({ at: asOf.getTime(), price: startPrice });
    const options = dvolAtOrBefore(dvol, asOf);
    const snapshot = prepareInput({ asOf, startPrice, history, options });
    if (train) {
      mlWeights = trainMlWeights(snapshot);
      trainedOn = date;
    }
    const forecasts = runAlgorithms(snapshot, mlWeights);

    for (const forecast of forecasts) {
      // Fade's live record starts at launch. Do not backfill it into the saved backtest.
      if (forecast.id === FADE_ID) continue;
      if (!byAlgo.has(forecast.id)) {
        byAlgo.set(forecast.id, { "1d": [], "7d": [], "30d": [], "365d": [] });
      }
      const bucket = byAlgo.get(forecast.id)!;
      for (const horizon of HORIZONS) {
        if (!horizonIds.includes(horizon.id)) continue;
        const endDate = addUtcDays(date, horizon.days);
        if (endDate > BACKTEST_END) continue;
        const endPrice = byDate.get(endDate);
        if (endPrice == null) continue;
        const probabilityUp = forecast.probabilities[horizon.id];
        const predicted = probabilityUp >= 0.5 ? "up" : "down";
        const scored = scorePrediction({ predicted, startPrice, endPrice });
        bucket[horizon.id].push({
          id: `${date}:${horizon.id}:${forecast.id}`,
          predicted,
          actual: scored.actual,
          hit: scored.hit,
          startPrice,
          endPrice,
          probabilityUp,
          horizon: horizon.id,
          source: "backtest",
        });
      }
    }
  }

  const result: Record<string, Record<HorizonId, WalkForwardScore>> = {};
  for (const [algorithm, horizons] of byAlgo) {
    result[algorithm] = {} as Record<HorizonId, WalkForwardScore>;
    for (const horizon of HORIZONS) {
      const summary = summarizePerformance(horizons[horizon.id], "backtest");
      result[algorithm][horizon.id] = {
        ...summary,
        source: "backtest",
        algorithm: storedAlgorithmId(algorithm, horizon.id),
        alwaysUp: summary.baseline,
        gapToAlwaysUp:
          summary.hitRate == null || summary.baseline.hitRate == null
            ? null
            : summary.hitRate - summary.baseline.hitRate,
        calibration: calibrationByDecile(horizons[horizon.id]),
      };
    }
  }
  return result;
}
