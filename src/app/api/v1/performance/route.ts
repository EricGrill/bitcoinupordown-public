import { preflight, v1 } from "@/lib/api-v1";
import { ensureDailyJob } from "@/lib/ensure-daily";
import { liveScoresByHorizon } from "@/lib/performance";
import { ALGORITHM_ID } from "@/lib/predict";

export const dynamic = "force-dynamic";

/** The 1-day record at the top level, and every horizon's live record under `horizons`. */
export function GET(request: Request) {
  return v1(request, {}, async ({ now }) => {
    const store = await ensureDailyJob(now);
    const horizons = liveScoresByHorizon(store.predictions);
    return { algorithm: ALGORITHM_ID, ...horizons["1d"], horizons };
  });
}

export const OPTIONS = preflight;
