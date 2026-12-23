import { NextResponse } from "next/server";
import { buildAlgorithmBoard } from "@/lib/algorithm-scores";
import { currentPredictionWindow } from "@/lib/clock";
import { ensureDailyJob } from "@/lib/ensure-daily";
import { WALK_FORWARD_SCORES } from "@/lib/walk-forward-live";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const now = new Date();
    const store = await ensureDailyJob(now);
    const window = currentPredictionWindow(now);
    return NextResponse.json({
      asOf: window.start.toISOString(),
      callDate: window.id,
      algorithms: buildAlgorithmBoard({
        predictions: store.predictions,
        callDate: window.id,
        backtest: WALK_FORWARD_SCORES,
      }),
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Algorithm lookup failed" },
      { status: 502 },
    );
  }
}
