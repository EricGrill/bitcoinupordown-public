import { preflight, v1 } from "@/lib/api-v1";
import { openEntryWindow } from "@/lib/bots";
import { currentPredictionWindow, PREDICTION_HOUR_ET, PREDICTION_TIME_ZONE } from "@/lib/clock";
import { ensureDailyJob } from "@/lib/ensure-daily";
import { houseLiveCalls } from "@/lib/house";
import { ALGORITHM_ID } from "@/lib/predict";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return v1(request, {}, async ({ now }) => {
    const store = await ensureDailyJob(now);
    const window = currentPredictionWindow(now);
    const calls = houseLiveCalls(store.predictions).filter((row) => row.callDate === window.id);
    return {
      algorithm: ALGORITHM_ID,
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
