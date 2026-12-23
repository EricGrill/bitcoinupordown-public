import { renderShareImage } from "@/app/share-image";
import { ensureDailyJob } from "@/lib/ensure-daily";
import { cardOrBranded, dailyCallCard, dailyCallFromPredictions } from "@/lib/share-card";
import { defaultDataDir, loadStore } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const alt = "Today's Bitcoin 1-day call";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default async function Image() {
  const card = await cardOrBranded(async () => {
    const now = new Date();
    const store = await ensureDailyJob(now).catch(() => loadStore(defaultDataDir()));
    const { date, call } = dailyCallFromPredictions(store.predictions, now);
    return dailyCallCard(call, date);
  });
  return renderShareImage(card);
}
