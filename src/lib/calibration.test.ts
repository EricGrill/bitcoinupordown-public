import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { calibrationByDecile } from "./calibration.ts";

describe("calibrationByDecile", () => {
  it("returns ten empty buckets for no predictions", () => {
    const buckets = calibrationByDecile([]);
    assert.equal(buckets.length, 10);
    assert.equal(buckets[0].lowerBound, 0);
    assert.equal(buckets[9].upperBound, 1);
    assert.ok(buckets.every((bucket) => bucket.sampleSize === 0));
    assert.ok(buckets.every((bucket) => bucket.averageProbabilityUp == null));
    assert.ok(buckets.every((bucket) => bucket.actualUpRate == null));
  });

  it("puts boundary probabilities in the correct buckets", () => {
    const buckets = calibrationByDecile([
      { probabilityUp: 0, actual: "down" },
      { probabilityUp: 0.0999, actual: "up" },
      { probabilityUp: 0.1, actual: "up" },
      { probabilityUp: 0.9999, actual: "down" },
      { probabilityUp: 1, actual: "up" },
    ]);
    assert.deepEqual(
      buckets.map((bucket) => bucket.sampleSize),
      [2, 1, 0, 0, 0, 0, 0, 0, 0, 2],
    );
    assert.equal(buckets[0].actualUpRate, 0.5);
    assert.equal(buckets[1].averageProbabilityUp, 0.1);
    assert.equal(buckets[9].actualUpRate, 0.5);
  });

  it("reports average stated probability and actual up rate", () => {
    const buckets = calibrationByDecile([
      { probabilityUp: 0.71, actual: "up" },
      { probabilityUp: 0.79, actual: "down" },
      { probabilityUp: 0.9, actual: "up" },
    ]);
    assert.equal(buckets[7].sampleSize, 2);
    assert.equal(buckets[7].averageProbabilityUp, 0.75);
    assert.equal(buckets[7].actualUpRate, 0.5);
    assert.equal(buckets[9].sampleSize, 1);
    assert.equal(buckets[9].actualUpRate, 1);
  });

  it("skips predictions without a usable probability", () => {
    const buckets = calibrationByDecile([
      { actual: "up" },
      { probabilityUp: Number.NaN, actual: "up" },
      { probabilityUp: -0.1, actual: "down" },
      { probabilityUp: 1.1, actual: "up" },
    ]);
    assert.equal(
      buckets.reduce((sum, bucket) => sum + bucket.sampleSize, 0),
      0,
    );
  });
});
