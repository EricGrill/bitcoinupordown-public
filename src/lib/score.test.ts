import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { scorePrediction, summarizePerformance, type SettledPrediction } from "./score.ts";

describe("scorePrediction", () => {
  it("records a hit when the predicted direction matches the settled day", () => {
    const scored = scorePrediction({
      predicted: "up",
      startPrice: 100,
      endPrice: 110,
    });
    assert.equal(scored.actual, "up");
    assert.equal(scored.hit, true);
  });

  it("records a miss when Bitcoin moved the other way", () => {
    const scored = scorePrediction({
      predicted: "up",
      startPrice: 100,
      endPrice: 90,
    });
    assert.equal(scored.actual, "down");
    assert.equal(scored.hit, false);
  });
});

describe("summarizePerformance", () => {
  it("reports hit rate across settled predictions only", () => {
    const rows: SettledPrediction[] = [
      { id: "2026-12-20", predicted: "up", actual: "up", hit: true, startPrice: 1, endPrice: 2 },
      { id: "2026-12-21", predicted: "down", actual: "up", hit: false, startPrice: 2, endPrice: 3 },
      { id: "2026-12-22", predicted: "up", actual: "up", hit: true, startPrice: 3, endPrice: 4 },
    ];
    const summary = summarizePerformance(rows);
    assert.equal(summary.settled, 3);
    assert.equal(summary.hits, 2);
    assert.equal(summary.misses, 1);
    assert.equal(summary.hitRate, 2 / 3);
  });

  it("returns a null hit rate before any day has settled", () => {
    const summary = summarizePerformance([]);
    assert.equal(summary.settled, 0);
    assert.equal(summary.hitRate, null);
  });

  it("scores probability accuracy with Brier and an always-up baseline", () => {
    const rows: SettledPrediction[] = [
      {
        id: "a",
        predicted: "up",
        actual: "up",
        hit: true,
        startPrice: 1,
        endPrice: 2,
        probabilityUp: 0.8,
      },
      {
        id: "b",
        predicted: "up",
        actual: "down",
        hit: false,
        startPrice: 2,
        endPrice: 1,
        probabilityUp: 0.8,
      },
    ];
    const summary = summarizePerformance(rows);
    // (0.8-1)^2 = 0.04; (0.8-0)^2 = 0.64; mean 0.34
    assert.ok(Math.abs((summary.brier ?? 0) - 0.34) < 1e-12);
    assert.equal(summary.baseline.hitRate, 0.5);
    // always-up with certainty: (1-1)^2 and (1-0)^2, mean 0.5
    assert.equal(summary.baseline.brier, 0.5);
    assert.equal(summary.settled, 2);
  });
});
