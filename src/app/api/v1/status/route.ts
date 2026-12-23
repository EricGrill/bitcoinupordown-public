import { preflight, v1 } from "@/lib/api-v1";
import { fetchMarketQuote } from "@/lib/prices";
import { buildStatusPayload } from "@/lib/status";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return v1(request, {}, async ({ now }) => {
    const quote = await fetchMarketQuote(now.getTime());
    return buildStatusPayload(quote.points, now.getTime());
  });
}

export const OPTIONS = preflight;
