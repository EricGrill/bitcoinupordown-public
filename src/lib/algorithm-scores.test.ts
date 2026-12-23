import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ALWAYS_UP_ID, MOMENTUM_ID } from "./algorithms.ts";
import { buildAlgorithmBoard, publishedCoreEntrants } from "./algorithm-scores.ts";
import type { StoredPrediction } from "./store.ts";

function row(partial: Partial<StoredPrediction> & Pick<StoredPrediction, "id" | "algorithm" | "horizon">): StoredPrediction {
  return {
    callDate: "2026-12-22",
    source: "live",
    predicted: "up",
    probabilityUp: 0.6,
    startPrice: 100,
    startedAt: "2026-12-22T14:00:00.000Z",
    endsAt: "2026-12-23T14:00:00.000Z",
    change24hPct: 1,
    ...partial,
  };
}

describe("algorithm leaderboard scores", () => {
  it("reports live sample size and the gap to always-up by horizon", () => {
    const predictions: StoredPrediction[] = [
      row({
        id: "m",
        algorithm: "momentum-24h",
        horizon: "1d",
        predicted: "down",
        probabilityUp: 0.4,
        endPrice: 90,
        actual: "down",
        hit: true,
        settledAt: "2026-12-23T14:00:00.000Z",
        callDate: "2026-12-21",
      }),
      row({
        id: "a",
        algorithm: ALWAYS_UP_ID,
        horizon: "1d",
        predicted: "up",
        probabilityUp: 1,
        endPrice: 90,
        actual: "down",
        hit: false,
        settledAt: "2026-12-23T14:00:00.000Z",
        callDate: "2026-12-21",
      }),
    ];
    const board = buildAlgorithmBoard({ predictions, callDate: "2026-12-22" });
    const momentum = board.find((entry) => entry.id === MOMENTUM_ID);
    const always = board.find((entry) => entry.id === ALWAYS_UP_ID);
    assert.equal(momentum?.live["1d"].sampleSize, 1);
    assert.equal(momentum?.live["1d"].hitRate, 1);
    assert.equal(momentum?.live["1d"].gapToAlwaysUp, 1);
    assert.equal(always?.live["1d"].hitRate, 0);
    assert.equal(always?.live["1d"].gapToAlwaysUp, 0);
  });

  it("counts a versioned algorithm as its own record", () => {
    const predictions: StoredPrediction[] = [
      row({
        id: "old",
        algorithm: "logit-returns@1",
        horizon: "1d",
        endPrice: 110,
        actual: "up",
        hit: true,
        settledAt: "x",
        callDate: "2026-12-21",
      }),
      row({
        id: "new",
        algorithm: "logit-returns@2",
        horizon: "1d",
        endPrice: 110,
        actual: "up",
        hit: true,
        settledAt: "x",
        callDate: "2026-12-21",
      }),
    ];
    const board = buildAlgorithmBoard({ predictions, callDate: "2026-12-22" });
    const current = board.find((entry) => entry.id === "logit-returns@1");
    assert.equal(current?.live["1d"].sampleSize, 1);
  });
});

describe("publishedCoreEntrants", () => {
  it("requires every core entrant on all four horizons", () => {
    assert.deepEqual(publishedCoreEntrants([], "2026-12-22"), []);
  });
});
