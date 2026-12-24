import {
  FADE_ID,
  MOMENTUM_ID,
  NO_HISTORY_ENTRANT_IDS,
  callFromProbability,
  hasDailyHistory,
  momentumCall,
  prepareInput,
  runAlgorithms,
  storedAlgorithmId,
  type OptionsSurface,
  type PriceSample,
} from "./algorithms.ts";
import { nineAmDaysBefore, windowForHorizon } from "./clock.ts";
import { percentChange } from "./direction.ts";
import { scoreGuessesForWindow } from "./guess-score.ts";
import { HORIZONS } from "./horizons.ts";
import { isHouseAlgorithm } from "./house.ts";
import { algorithmFor, probabilityUpFromChange } from "./predict.ts";
import { scorePrediction } from "./score.ts";
import { SettlementPriceError } from "./settlement-price.ts";
import {
  clearSettlementWait,
  loadSettlementWaits,
  recordSettlementWait,
  saveSettlementWaits,
  settlementRetryDue,
  settlementWaitFor,
  settlementWaitKey,
  type SettlementWait,
} from "./settlement-wait.ts";
import { loadStore, saveStore, type StoredPrediction } from "./store.ts";

export type DailyJobInput = {
  now: Date;
  dataDir: string;
  /** Bitcoin's price at a past instant. A late run must not use the current price. */
  priceAt: (at: Date, callDate: string) => Promise<number>;
  /** Extra prices available at or before 9:00 AM. Future points are stripped. */
  history?: PriceSample[];
  options?: OptionsSurface | null;
  /** Runs before the calls are saved, so the published inputs always exist before the calls they explain. */
  beforeSave?: (day: { date: string; asOf: Date; rows: StoredPrediction[] }) => Promise<void>;
};

export type DailyJobResult = {
  settled: StoredPrediction[];
  created: StoredPrediction[];
  waiting: SettlementWait[];
};

function liveSlot(row: StoredPrediction): string {
  return `${row.callDate}:${row.horizon}:${row.algorithm}`;
}

export async function runDailyJob(input: DailyJobInput): Promise<DailyJobResult> {
  const store = await loadStore(input.dataDir);
  const waits = await loadSettlementWaits(input.dataDir);
  const settled: StoredPrediction[] = [];
  const priceCache = new Map<string, number>();
  const priceAtCached = async (at: Date, callDate: string): Promise<number | null> => {
    const wait = settlementWaitFor(waits, callDate, at);
    if (wait && !settlementRetryDue(wait, input.now)) return null;
    const key = settlementWaitKey(callDate, at);
    const cached = priceCache.get(key);
    if (cached != null) return cached;
    try {
      const price = await input.priceAt(at, callDate);
      priceCache.set(key, price);
      clearSettlementWait(waits, callDate, at);
      return price;
    } catch (error) {
      if (error instanceof SettlementPriceError) {
        recordSettlementWait(waits, callDate, at, error.quotes, error.missing, input.now);
        return null;
      }
      throw error;
    }
  };

  for (const prediction of store.predictions) {
    if (prediction.source !== "live") continue;
    if (prediction.settledAt) continue;
    if (Date.parse(prediction.endsAt) > input.now.getTime()) continue;
    const endPrice = await priceAtCached(new Date(prediction.endsAt), prediction.callDate);
    if (endPrice == null) continue;
    const scored = scorePrediction({
      predicted: prediction.predicted,
      startPrice: prediction.startPrice,
      endPrice,
    });
    prediction.endPrice = endPrice;
    prediction.actual = scored.actual;
    prediction.hit = scored.hit;
    prediction.settledAt = input.now.toISOString();
    settled.push(prediction);
    // Every algorithm settles at the same price, so guesses are scored once, with the house call.
    if (isHouseAlgorithm(prediction.algorithm, prediction.horizon)) {
      await scoreGuessesForWindow(input.dataDir, prediction.callDate, scored.actual, prediction.settledAt, prediction.horizon);
    }
  }

  const window = windowForHorizon(input.now, 1);
  const created: StoredPrediction[] = [];
  const windowOpen = input.now.getTime() >= window.start.getTime();
  if (windowOpen) {
    const existing = new Set(
      store.predictions.filter((row) => row.source === "live" && row.callDate === window.id).map(liveSlot),
    );
    const startPrice = await priceAtCached(window.start, window.id);
    if (startPrice != null) {
      const history: PriceSample[] = [...(input.history ?? [])];
      history.push({ at: window.start.getTime(), price: startPrice });
      const priorPrices = new Map<string, number>();
      for (const horizon of HORIZONS) {
        const priorAt = nineAmDaysBefore(window.start, horizon.days);
        const priorPrice = await priceAtCached(priorAt, window.id);
        if (priorPrice == null) break;
        priorPrices.set(horizon.id, priorPrice);
        history.push({ at: priorAt.getTime(), price: priorPrice });
      }

      if (priorPrices.size === HORIZONS.length) {
        const snapshot = prepareInput({
          asOf: window.start,
          startPrice,
          history,
          options: input.options ?? null,
        });
        // Without the daily closes some models would only guess 50%. Leave them out; the scheduler retries.
        const complete = hasDailyHistory(input.history ?? [], window.start);
        const forecasts = runAlgorithms(snapshot).filter((row) => complete || NO_HISTORY_ENTRANT_IDS.includes(row.id));

        for (const forecast of forecasts) {
          for (const horizon of HORIZONS) {
            const algorithm = storedAlgorithmId(forecast.id, horizon.id);
            if (existing.has(`${window.id}:${horizon.id}:${algorithm}`)) continue;
            const priorPrice = priorPrices.get(horizon.id)!;
            const change24hPct = percentChange(priorPrice, startPrice);
            const houseProbabilityUp = probabilityUpFromChange(change24hPct);
            const probabilityUp =
              forecast.id === MOMENTUM_ID
                ? houseProbabilityUp
                : forecast.id === FADE_ID
                  ? 1 - houseProbabilityUp
                  : forecast.probabilities[horizon.id];
            const predicted =
              forecast.id === MOMENTUM_ID ? momentumCall(change24hPct) : callFromProbability(probabilityUp);
            const horizonWindow = windowForHorizon(input.now, horizon.days);
            const row: StoredPrediction = {
              id: forecast.id === MOMENTUM_ID ? `${window.id}:${horizon.id}` : `${window.id}:${horizon.id}:${algorithm}`,
              callDate: window.id,
              horizon: horizon.id,
              source: "live",
              predicted,
              probabilityUp,
              algorithm: forecast.id === MOMENTUM_ID ? algorithmFor(horizon.id) : algorithm,
              startPrice,
              startedAt: window.start.toISOString(),
              endsAt: horizonWindow.end.toISOString(),
              madeAt: input.now.toISOString(),
              change24hPct,
            };
            store.predictions.push(row);
            created.push(row);
          }
        }
      }
    }
  }

  if (created.length > 0) {
    await input.beforeSave?.({
      date: window.id,
      asOf: window.start,
      rows: store.predictions.filter((row) => row.source === "live" && row.callDate === window.id),
    });
  }
  await saveSettlementWaits(input.dataDir, waits);
  await saveStore(input.dataDir, store);
  return { settled, created, waiting: Object.values(waits) };
}
