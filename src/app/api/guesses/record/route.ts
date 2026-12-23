import { NextResponse } from "next/server";
import { defaultDataDir } from "@/lib/store";
import { exportTrackRecord, GuessError } from "@/lib/guess-service";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const pubkey = url.searchParams.get("pubkey") ?? "";
    const record = await exportTrackRecord(defaultDataDir(), pubkey, new Date());
    return NextResponse.json(record);
  } catch (error) {
    const status = error instanceof GuessError ? error.status : 400;
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not export track record" },
      { status },
    );
  }
}
