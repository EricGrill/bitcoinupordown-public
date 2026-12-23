import { NextResponse } from "next/server";
import { loadBacktestScores } from "@/lib/backtest-live";
import { backtestHorizons } from "@/lib/backtest";
import { ensureDailyJob } from "@/lib/ensure-daily";
import { buildPerformancePayload } from "@/lib/performance";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const store = await ensureDailyJob(new Date());
    let backtest;
    try {
      backtest = await loadBacktestScores();
    } catch {
      backtest = backtestHorizons([]);
    }
    return NextResponse.json(buildPerformancePayload(store.predictions, backtest));
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Performance lookup failed" },
      { status: 502 },
    );
  }
}
