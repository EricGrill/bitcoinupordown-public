import { NextResponse } from "next/server";
import { loadRitualView } from "@/lib/ritual-load";
import { defaultDataDir } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const pubkey = url.searchParams.get("pubkey");
    const priceAvailable = url.searchParams.get("price") !== "0";
    const view = await loadRitualView(defaultDataDir(), new Date(), pubkey, priceAvailable);
    return NextResponse.json(view);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not load the daily ritual" },
      { status: 400 },
    );
  }
}
