import { jsonBody, preflight, v1 } from "@/lib/api-v1";
import { loadApiData, updateApiData } from "@/lib/api-store";
import { openEntryWindow, publicBot, registerBot } from "@/lib/bots";

export const dynamic = "force-dynamic";

/** Bots registered with your key. */
export function GET(request: Request) {
  return v1(request, { requireKey: true }, async ({ dataDir, key }) => {
    const data = await loadApiData(dataDir);
    return { bots: data.bots.filter((bot) => bot.ownerKeyId === key!.id).map(publicBot) };
  });
}

/** Register a bot. It joins the leaderboard and can enter a call before each 9:00 AM Eastern lock. */
export function POST(request: Request) {
  return v1(request, { requireKey: true, status: 201 }, async ({ now, dataDir, key }) => {
    const body = await jsonBody(request);
    const bot = await updateApiData(dataDir, (data) => registerBot(data, key!.id, body, now));
    return { bot: publicBot(bot), entries: openEntryWindow(now) };
  });
}

export const OPTIONS = preflight;
