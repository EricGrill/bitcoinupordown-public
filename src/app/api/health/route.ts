import { NextResponse } from "next/server";
import { loadSettlementWaits, settlementHealth } from "@/lib/settlement-wait";
import { defaultDataDir } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function GET() {
  const settlement = settlementHealth(await loadSettlementWaits(defaultDataDir()), new Date());
  return NextResponse.json({ ok: settlement.ok, settlement }, { status: settlement.ok ? 200 : 503 });
}
