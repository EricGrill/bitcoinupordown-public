import { NextResponse } from "next/server";
import { loadSettlementWaits, settlementHealth } from "@/lib/settlement-wait";
import { defaultDataDir } from "@/lib/store";

export const dynamic = "force-dynamic";

/** Red after a 6-hour price stall. Separate from /api/health, which the container check probes: a stall must not take the site down. */
export async function GET() {
  const settlement = settlementHealth(await loadSettlementWaits(defaultDataDir()), new Date());
  return NextResponse.json(settlement, { status: settlement.ok ? 200 : 503 });
}
