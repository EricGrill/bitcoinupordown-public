import { summarizeWindows, type MarketSummary, type PricePoint } from "./windows.ts";

export function buildStatusPayload(points: PricePoint[], now: number): MarketSummary & { asset: "BTC" } {
  return { asset: "BTC", ...summarizeWindows(points, now) };
}
