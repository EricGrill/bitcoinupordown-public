import { preflight, v1 } from "@/lib/api-v1";
import { openEntryWindow } from "@/lib/bots";
import { currentPredictionWindow, PREDICTION_HOUR_ET, PREDICTION_TIME_ZONE } from "@/lib/clock";
import { ensureDailyJob } from "@/lib/ensure-daily";
import { houseLiveCalls } from "@/lib/house";
import { ALGORITHM_ID } from "@/lib/predict";
import {
  QUORUM_RETRY_MS,
  QUORUM_STALL_AFTER_MS,
  loadSettlementWaits,
  settlementWaitFor,
  withSettlementWait,
} from "@/lib/settlement-wait";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return v1(request, {}, async ({ now, dataDir }) => {
    const store = await ensureDailyJob(now);
    const waits = await loadSettlementWaits(dataDir);
    const window = currentPredictionWindow(now);
    const storedCalls = houseLiveCalls(store.predictions).filter((row) => row.callDate === window.id);
    const calls = storedCalls.map((row) => withSettlementWait(row, waits));
    const currentWait = settlementWaitFor(waits, window.id, window.start);
    const activeWaits = [
      ...(currentWait ? [currentWait] : []),
      ...storedCalls.flatMap((row) => {
        const wait = settlementWaitFor(waits, row.callDate, new Date(row.endsAt));
        return wait ? [wait] : [];
      }),
    ];
    const active = activeWaits[0];
    return {
      algorithm: ALGORITHM_ID,
      status: active?.status ?? "ok",
      quotes: active?.quotes ?? [],
      missing: active?.missing ?? [],
      retryEverySeconds: QUORUM_RETRY_MS / 1000,
      stallAfterHours: QUORUM_STALL_AFTER_MS / 3_600_000,
      waiting: activeWaits,
      window: {
        id: window.id,
        start: window.start.toISOString(),
        end: window.end.toISOString(),
        timeZone: PREDICTION_TIME_ZONE,
        hour: PREDICTION_HOUR_ET,
      },
      prediction: calls.find((row) => row.horizon === "1d") ?? null,
      calls,
      entries: openEntryWindow(now),
    };
  });
}

export const OPTIONS = preflight;
