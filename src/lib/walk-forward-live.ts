import type { HorizonId } from "./horizons.ts";
import type { WalkForwardScore } from "./walk-forward.ts";
import saved from "./walk-forward-scores.json" with { type: "json" };

/** Backtest scores computed ahead of time by `npm run backtest`. The dates are fixed, so they never go stale. */
export const WALK_FORWARD_SCORES = saved.scores as unknown as Record<string, Record<HorizonId, WalkForwardScore>>;
export const WALK_FORWARD_RANGE = { start: saved.start, end: saved.end };
