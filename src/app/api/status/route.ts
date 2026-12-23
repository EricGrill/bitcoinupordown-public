import { NextResponse } from "next/server";
import { fetchMarketQuote } from "@/lib/prices";
import { buildStatusPayload } from "@/lib/status";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const quote = await fetchMarketQuote();
    return NextResponse.json(buildStatusPayload(quote.points, Date.now()));
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Price lookup failed" },
      { status: 502 },
    );
  }
}
