import { NextResponse } from "next/server";
import { ensureDailyJob } from "@/lib/ensure-daily";

export const dynamic = "force-dynamic";

function authorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return true;
  const header = request.headers.get("authorization");
  return header === `Bearer ${secret}`;
}

export async function POST(request: Request) {
  if (!authorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const store = await ensureDailyJob(new Date());
    return NextResponse.json({ ok: true, predictions: store.predictions.length });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Daily job failed" },
      { status: 502 },
    );
  }
}

export async function GET(request: Request) {
  return POST(request);
}
