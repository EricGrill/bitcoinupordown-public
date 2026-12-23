import { NextResponse } from "next/server";
import { currentPredictionWindow } from "@/lib/clock";
import { ensureDailyJob } from "@/lib/ensure-daily";
import { HORIZONS } from "@/lib/horizons";
import { houseLiveCalls } from "@/lib/house";
import { ALGORITHM_ID } from "@/lib/predict";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const now = new Date();
    const store = await ensureDailyJob(now);
    const window = currentPredictionWindow(now);
    const calls = HORIZONS.map((horizon) =>
      houseLiveCalls(store.predictions).find(
        (prediction) => prediction.callDate === window.id && prediction.horizon === horizon.id,
      ) ?? null,
    );
    const current = calls.find((prediction) => prediction?.horizon === "1d") ?? null;
    return NextResponse.json({
      algorithm: ALGORITHM_ID,
      window: {
        id: window.id,
        start: window.start.toISOString(),
        end: window.end.toISOString(),
        timeZone: "America/New_York",
        hour: 9,
      },
      prediction: current,
      calls,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Prediction lookup failed" },
      { status: 502 },
    );
  }
}
