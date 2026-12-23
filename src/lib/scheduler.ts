import { publishedCoreEntrants } from "./algorithm-scores.ts";
import { retryStampsIn } from "./attest.ts";
import { PRICE_READY_MS, currentPredictionWindow, nextPredictionInstant } from "./clock.ts";
import { ALL_CORE_ENTRANTS, ensureAttested, ensureDailyJob, ensureNostrPublished } from "./ensure-daily.ts";
import { openDueTimelocks, dueTimelockCount } from "./guess-timelock.ts";
import { retryNostrIn } from "./nostr.ts";
import { dispatchPushSafely, untilReminderWindow } from "./push.ts";
import { loadSettlementWaits, nextSettlementRetryIn } from "./settlement-wait.ts";
import { defaultDataDir } from "./store.ts";

const RETRY_MS = 60_000;
const MISSING_ENTRANT_RETRY_MS = 2 * 60_000;

let started = false;

export function startScheduler() {
  if (started) return;
  started = true;

  const tick = async () => {
    let delay = Infinity;
    try {
      const now = new Date();
      const { predictions } = await ensureDailyJob(now, ALL_CORE_ENTRANTS);
      const published = publishedCoreEntrants(predictions, currentPredictionWindow(now).id);
      if (published.length < ALL_CORE_ENTRANTS.length) delay = MISSING_ENTRANT_RETRY_MS;
      const quorumRetryIn = nextSettlementRetryIn(await loadSettlementWaits(defaultDataDir()), new Date());
      if (quorumRetryIn != null) delay = Math.min(delay, quorumRetryIn);
    } catch (error) {
      delay = RETRY_MS;
      console.error("daily prediction job failed", error);
    }
    const [attestDelay, nostrDelay] = await Promise.all([
      ensureAttested(new Date())
        .then((index) => retryStampsIn(index) ?? Infinity)
        .catch((error) => {
          console.error("daily attestation failed", error);
          return RETRY_MS;
        }),
      ensureNostrPublished(new Date())
        .then((index) => retryNostrIn(index) ?? Infinity)
        .catch((error) => {
          console.error("daily Nostr publish failed", error);
          return RETRY_MS;
        }),
      dispatchPushSafely({ dataDir: defaultDataDir(), now: new Date() }),
    ]);
    delay = Math.min(delay, attestDelay, nostrDelay, untilReminderWindow(new Date()));

    try {
      await openDueTimelocks(defaultDataDir(), new Date());
      if ((await dueTimelockCount(defaultDataDir(), new Date())) > 0) {
        delay = Math.min(delay, RETRY_MS);
      }
    } catch (error) {
      delay = Math.min(delay, RETRY_MS);
      console.error("automatic guess reveal failed", error);
    }

    const untilNext = Math.max(5_000, nextPredictionInstant(new Date()).getTime() + PRICE_READY_MS - Date.now());
    setTimeout(tick, Math.min(delay, untilNext));
  };

  void tick();
}
