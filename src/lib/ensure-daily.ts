import { CORE_ENTRANT_IDS, MOMENTUM_ID, storedAlgorithmId, type PriceSample } from "./algorithms.ts";
import { attestDailyRecords, saveCallInputs, type StampIndex } from "./attest.ts";
import { BACKTEST_START } from "./backtest.ts";
import { buildCallInputs } from "./call-inputs.ts";
import { PRICE_READY_MS, currentPredictionWindow } from "./clock.ts";
import { runDailyJob } from "./daily-job.ts";
import { HORIZONS } from "./horizons.ts";
import { publishNostrRecords, type NostrIndex } from "./nostr.ts";
import { fetchDvolAt } from "./options-odds.ts";
import { loadPriceBook, priceFromBook, scoredPriceAt } from "./price-quotes.ts";
import { fetchCoinbaseDailyCloses } from "./prices.ts";
import { defaultDataDir, loadStore, type StoreData } from "./store.ts";
import { historyFromCloses } from "./walk-forward.ts";

// The scheduler and the pages are bundled separately, so share in-flight work through globalThis.
const inFlight = globalThis as typeof globalThis & {
  __btcudDaily?: Promise<StoreData>;
  __btcudAttest?: Promise<StampIndex>;
  __btcudNostr?: Promise<NostrIndex>;
};

/**
 * Settle and open calls if any are due. Concurrent callers share one run.
 * Page views only wait for the house calls; the scheduler also fills in any missing algorithm.
 */
export function ensureDailyJob(now = new Date(), entrants = [MOMENTUM_ID]): Promise<StoreData> {
  return (inFlight.__btcudDaily ??= runIfDue(now, entrants).finally(() => {
    inFlight.__btcudDaily = undefined;
  }));
}

/** Write and stamp the daily files. Talks to the calendars, so page views never wait for it. */
export function ensureAttested(now = new Date()): Promise<StampIndex> {
  return (inFlight.__btcudAttest ??= attestDailyRecords({ dataDir: defaultDataDir(), now }).finally(() => {
    inFlight.__btcudAttest = undefined;
  }));
}

/** Sign and publish daily calls and settlements to Nostr relays. Never blocks the 9:00 AM call or page views. */
export function ensureNostrPublished(now = new Date()): Promise<NostrIndex> {
  return (inFlight.__btcudNostr ??= publishNostrRecords({ dataDir: defaultDataDir(), now }).finally(() => {
    inFlight.__btcudNostr = undefined;
  }));
}

function utcDaysBefore(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day - days)).toISOString().slice(0, 10);
}

export const ALL_CORE_ENTRANTS = CORE_ENTRANT_IDS;

async function runIfDue(now: Date, entrants: string[]): Promise<StoreData> {
  const dataDir = defaultDataDir();
  const store = await loadStore(dataDir);
  const window = currentPredictionWindow(now);
  const live = store.predictions.filter((prediction) => prediction.source === "live");
  const hasCurrent = entrants.every((entrant) =>
    HORIZONS.every((horizon) =>
      live.some(
        (prediction) =>
          prediction.callDate === window.id &&
          prediction.horizon === horizon.id &&
          prediction.algorithm === storedAlgorithmId(entrant, horizon.id),
      ),
    ),
  );
  const needsSettle = live.some(
    (prediction) => !prediction.settledAt && Date.parse(prediction.endsAt) <= now.getTime(),
  );
  if (hasCurrent && !needsSettle) return store;
  if (now.getTime() < window.start.getTime() + PRICE_READY_MS) return store;

  let history: PriceSample[] | undefined;
  try {
    const closes = await fetchCoinbaseDailyCloses(utcDaysBefore(BACKTEST_START, 40), window.id);
    history = historyFromCloses(closes, window.id);
  } catch (error) {
    console.error("daily algorithm history unavailable", error);
  }

  let options = null;
  try {
    options = await fetchDvolAt(window.start);
  } catch (error) {
    console.error("options surface unavailable", error);
  }

  await runDailyJob({
    now,
    dataDir,
    priceAt: (at, callDate) => scoredPriceAt(dataDir, at, callDate),
    history,
    options,
    // The calls matter more than the file that explains them, so a failure here never stops them.
    beforeSave: async (day) => {
      try {
        const book = await loadPriceBook(dataDir);
        const priceOf = (at: Date) => priceFromBook(book, at, day.date);
        await saveCallInputs(dataDir, buildCallInputs({ ...day, priceOf, history: history ?? [], options }));
      } catch (error) {
        console.error("call inputs not saved", error);
      }
    },
  });
  ensureAttested(now).catch((error) => console.error("daily attestation failed", error));
  ensureNostrPublished(now).catch((error) => console.error("daily Nostr publish failed", error));
  return loadStore(dataDir);
}
