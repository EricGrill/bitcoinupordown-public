import { handleGuessPost } from "@/lib/guess-request";
import { acceptReveal } from "@/lib/guess-service";
import { defaultDataDir } from "@/lib/store";

export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return handleGuessPost(request, async (event) => {
    const { windowId, horizon, pubkey, guess, confidence, revealedAt } = await acceptReveal(defaultDataDir(), new Date(), event);
    return { windowId, horizon, pubkey, guess, confidence, revealedAt };
  });
}
