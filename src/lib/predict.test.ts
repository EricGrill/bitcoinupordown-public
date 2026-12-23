import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ALGORITHM_ID, predictNextDay, probabilityUpFromChange } from "./predict.ts";

describe("predictNextDay", () => {
  it("uses 24-hour momentum: up after a rise, down otherwise", () => {
    assert.equal(ALGORITHM_ID, "momentum-24h");
    assert.equal(predictNextDay(1.5), "up");
    assert.equal(predictNextDay(-0.2), "down");
    assert.equal(predictNextDay(0), "down");
  });
});

describe("probabilityUpFromChange", () => {
  it("turns the 24-hour move into a probability of going up", () => {
    assert.equal(probabilityUpFromChange(0), 0.49);
    assert.equal(probabilityUpFromChange(1.6), 0.58);
    assert.equal(probabilityUpFromChange(-1.6), 0.42);
    assert.equal(probabilityUpFromChange(20), 0.95);
    assert.equal(probabilityUpFromChange(-20), 0.05);
  });
});
