import { preflight, v1 } from "@/lib/api-v1";
import { loadApiData } from "@/lib/api-store";
import { buildLeaderboard, openEntryWindow } from "@/lib/bots";
import { ensureDailyJob } from "@/lib/ensure-daily";
import { loadGuessStore } from "@/lib/guess-store";
import { loadStore } from "@/lib/store";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return v1(request, {}, async ({ now, dataDir }) => {
    const [store, data, guessStore] = await Promise.all([
      ensureDailyJob(now).catch(() => loadStore(dataDir)),
      loadApiData(dataDir),
      loadGuessStore(dataDir),
    ]);
    return { leaderboard: buildLeaderboard(data, store.predictions, guessStore.guesses), entries: openEntryWindow(now) };
  });
}

export const OPTIONS = preflight;
