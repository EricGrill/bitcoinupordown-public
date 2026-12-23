import { algorithmFor } from "./predict.ts";
import type { HorizonId } from "./horizons.ts";
import type { StoredPrediction } from "./store.ts";

/** House homepage, attestation, and bot ranking stay on the original momentum calls. Fade the bot is a rival, not the house call. */
export function isHouseAlgorithm(algorithm: string, horizon?: HorizonId): boolean {
  if (horizon) return algorithm === algorithmFor(horizon);
  return algorithm === "momentum-24h" || /^momentum-(7d|30d|365d)$/.test(algorithm);
}

export function houseLiveCalls(predictions: StoredPrediction[]): StoredPrediction[] {
  return predictions.filter((row) => row.source === "live" && isHouseAlgorithm(row.algorithm, row.horizon));
}
