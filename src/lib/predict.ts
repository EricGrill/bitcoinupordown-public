import type { Call } from "./direction.ts";
import type { HorizonId } from "./horizons.ts";

/** The 1-day algorithm. It is the entrant that bots and guesses are ranked against. */
export const ALGORITHM_ID = "momentum-24h";

/** Each horizon looks back over its own length, so each is its own algorithm. */
export function algorithmFor(horizon: HorizonId): string {
  return horizon === "1d" ? ALGORITHM_ID : `momentum-${horizon}`;
}

export function predictNextDay(change24hPct: number): Call {
  return change24hPct > 0 ? "up" : "down";
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Map the 24-hour percent move onto P(up). A flat or down day stays at or below 49%. */
export function probabilityUpFromChange(change24hPct: number): number {
  const raw = 0.5 + change24hPct / 20;
  if (change24hPct > 0) return clamp(raw, 0.51, 0.95);
  return clamp(raw, 0.05, 0.49);
}
