import { NextResponse } from "next/server";
import { ensureDailyJob } from "@/lib/ensure-daily";
import { GuessError, guessProfile } from "@/lib/guess-service";
import { defaultDataDir, loadStore } from "@/lib/store";

export const dynamic = "force-dynamic";

/** A key's public profile: score by horizon, streaks and the beat-the-bot badge. */
export async function GET(request: Request) {
  try {
    const now = new Date();
    const pubkey = new URL(request.url).searchParams.get("pubkey") ?? "";
    const store = await ensureDailyJob(now).catch(() => loadStore(defaultDataDir()));
    return NextResponse.json(await guessProfile(defaultDataDir(), pubkey, now, store.predictions));
  } catch (error) {
    const status = error instanceof GuessError ? error.status : 400;
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not load profile" }, { status });
  }
}
