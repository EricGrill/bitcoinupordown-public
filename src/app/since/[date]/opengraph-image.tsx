import { renderShareImage } from "@/app/share-image";
import { cardOrBranded, sinceShareCard } from "@/lib/share-card";
import { loadSincePage } from "@/lib/since";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const alt = "Whether Bitcoin is up or down since a date";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default async function Image({ params }: { params: Promise<{ date: string }> }) {
  const card = await cardOrBranded(async () => {
    const { date } = await params;
    const page = await loadSincePage(date);
    return sinceShareCard(page.result ?? { ok: false }, page.today);
  });
  return renderShareImage(card);
}
