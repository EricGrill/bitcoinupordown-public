import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildPerformancePayload } from "../../lib/performance.ts";
import type { StoredPrediction } from "../../lib/store.ts";

describe("buildPerformancePayload", () => {
  it("reports settled count, hit rate, Brier, and baseline for each horizon", () => {
    const predictions: StoredPrediction[] = [
      {
        id: "2026-12-20:1d",
        callDate: "2026-12-20",
        horizon: "1d",
        source: "live",
        predicted: "up",
        probabilityUp: 0.7,
        algorithm: "momentum-24h",
        startPrice: 100,
        startedAt: "2026-12-20T14:00:00.000Z",
        endsAt: "2026-12-21T14:00:00.000Z",
        change24hPct: 1,
        endPrice: 110,
        actual: "up",
        hit: true,
        settledAt: "2026-12-21T14:00:00.000Z",
      },
      {
        id: "2026-12-20:7d",
        callDate: "2026-12-20",
        horizon: "7d",
        source: "live",
        predicted: "up",
        probabilityUp: 0.7,
        algorithm: "momentum-24h",
        startPrice: 100,
        startedAt: "2026-12-20T14:00:00.000Z",
        endsAt: "2026-12-27T14:00:00.000Z",
        change24hPct: 1,
      },
    ];
    const payload = buildPerformancePayload(predictions, {
      "1d": {
        source: "backtest",
        settled: 8,
        hits: 4,
        misses: 4,
        hitRate: 0.5,
        brier: 0.25,
        baseline: { hitRate: 0.52, brier: 0.48 },
      },
      "7d": {
        source: "backtest",
        settled: 8,
        hits: 4,
        misses: 4,
        hitRate: 0.5,
        brier: 0.25,
        baseline: { hitRate: 0.53, brier: 0.47 },
      },
      "30d": {
        source: "backtest",
        settled: 8,
        hits: 4,
        misses: 4,
        hitRate: 0.5,
        brier: 0.25,
        baseline: { hitRate: 0.56, brier: 0.44 },
      },
      "365d": {
        source: "backtest",
        settled: 8,
        hits: 4,
        misses: 4,
        hitRate: 0.5,
        brier: 0.25,
        baseline: { hitRate: 0.64, brier: 0.36 },
      },
    });
    assert.equal(payload.live["1d"].settled, 1);
    assert.equal(payload.live["1d"].hitRate, 1);
    assert.ok(Math.abs((payload.live["1d"].brier ?? 0) - 0.09) < 1e-12);
    assert.equal(payload.live["7d"].settled, 0);
    assert.equal(payload.backtest["365d"].settled, 8);
    assert.equal(payload.backtest["365d"].source, "backtest");
    assert.equal(payload.live["1d"].source, "live");
  });
});
