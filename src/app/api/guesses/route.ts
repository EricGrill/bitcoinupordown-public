import { NextResponse } from "next/server";
import { ensureDailyJob } from "@/lib/ensure-daily";
import { defaultDataDir, loadStore } from "@/lib/store";
import { handleGuessPost } from "@/lib/guess-request";
import { acceptCommitment, listGuesses } from "@/lib/guess-service";
import { parseTimelock } from "@/lib/guess-timelock";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const windowId = url.searchParams.get("window") ?? undefined;
    const now = new Date();
    const store = await ensureDailyJob(now).catch(() => loadStore(defaultDataDir()));
    const payload = await listGuesses(defaultDataDir(), now, windowId, store.predictions);
    return NextResponse.json(payload);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Guess lookup failed" },
      { status: 502 },
    );
  }
}

export function POST(request: Request) {
  return handleGuessPost(request, async (event, body) => {
    const timelock = parseTimelock(body.timelock);
    const { windowId, horizon, pubkey, commitment, committedAt } = await acceptCommitment(
      defaultDataDir(),
      new Date(),
      event,
      timelock,
    );
    return { windowId, horizon, pubkey, commitment, committedAt };
  });
}
