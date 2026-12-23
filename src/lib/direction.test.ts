import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { directionFromChange, percentChange } from "./direction.ts";

describe("percentChange", () => {
  it("returns the percent move from start to end", () => {
    assert.equal(percentChange(100, 110), 10);
    assert.equal(percentChange(200, 150), -25);
  });

  it("returns 0 when the start price is missing or zero", () => {
    assert.equal(percentChange(0, 100), 0);
  });
});

describe("directionFromChange", () => {
  it("calls a rise up, a drop down, and no move flat", () => {
    assert.equal(directionFromChange(1.2), "up");
    assert.equal(directionFromChange(-0.01), "down");
    assert.equal(directionFromChange(0), "flat");
  });
});
