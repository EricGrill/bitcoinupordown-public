import { preflight, v1 } from "@/lib/api-v1";
import { loadApiData } from "@/lib/api-store";
import { ApiError, buildLeaderboard, publicBot, scoreBotCalls } from "@/lib/bots";
import { ensureDailyJob } from "@/lib/ensure-daily";
import { loadGuessStore } from "@/lib/guess-store";
import { loadStore } from "@/lib/store";

export const dynamic = "force-dynamic";

/** A bot's profile, standing and scored calls. Public. */
export function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return v1(request, {}, async ({ now, dataDir }) => {
    const { id } = await context.params;
    const [store, data, guessStore] = await Promise.all([
      ensureDailyJob(now).catch(() => loadStore(dataDir)),
      loadApiData(dataDir),
      loadGuessStore(dataDir),
    ]);
    const bot = data.bots.find((row) => row.id === id);
    if (!bot) throw new ApiError(404, "bot_not_found", "no bot with that id");
    return {
      bot: publicBot(bot),
      standing: buildLeaderboard(data, store.predictions, guessStore.guesses).find((row) => row.id === id) ?? null,
      calls: scoreBotCalls(data, id, store.predictions),
    };
  });
}

export const OPTIONS = preflight;
