import { renderShareImage } from "@/app/share-image";
import { buildProfile } from "@/lib/guess-score";
import { loadGuessStore } from "@/lib/guess-store";
import { brandedCard, cardOrBranded, profileShareCard } from "@/lib/share-card";
import { defaultDataDir, loadStore } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const alt = "Guesser record versus the bot";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default async function Image({ params }: { params: Promise<{ pubkey: string }> }) {
  const card = await cardOrBranded(async () => {
    const { pubkey } = await params;
    if (!/^[0-9a-fA-F]{64}$/.test(pubkey)) return brandedCard("Play today's call at bitcoinupordown.com");
    const [guesses, store] = await Promise.all([loadGuessStore(defaultDataDir()), loadStore(defaultDataDir())]);
    return profileShareCard(buildProfile(guesses.guesses, store.predictions, pubkey));
  });
  return renderShareImage(card);
}
