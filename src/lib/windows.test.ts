import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { WINDOWS, summarizeWindows, type PricePoint } from "./windows.ts";

const hour = 60 * 60 * 1000;
const now = Date.parse("2026-12-22T15:00:00.000Z");

function series(): PricePoint[] {
  return [
    { t: now - 365 * 24 * hour, price: 40000 },
    { t: now - 30 * 24 * hour, price: 50000 },
    { t: now - 7 * 24 * hour, price: 42000 },
    { t: now - 24 * hour, price: 44000 },
    { t: now, price: 45421 },
  ];
}

describe("WINDOWS", () => {
  it("covers the last 24 hours, week, month, and year", () => {
    assert.deepEqual(
      WINDOWS.map((window) => window.id),
      ["24h", "7d", "30d", "365d"],
    );
  });
});

describe("summarizeWindows", () => {
  it("marks each window up or down from the price at the window start", () => {
    const summary = summarizeWindows(series(), now);
    assert.equal(summary.priceUsd, 45421);
    assert.equal(summary.windows["24h"].direction, "up");
    assert.equal(summary.windows["7d"].direction, "up");
    assert.equal(summary.windows["30d"].direction, "down");
    assert.equal(summary.windows["365d"].direction, "up");
    assert.equal(summary.windows["24h"].startPrice, 44000);
    assert.equal(summary.windows["24h"].endPrice, 45421);
  });

  it("uses the nearest earlier sample when an exact timestamp is missing", () => {
    const points: PricePoint[] = [
      { t: now - 25 * hour, price: 43000 },
      { t: now - 2 * hour, price: 45000 },
      { t: now, price: 44900 },
    ];
    const summary = summarizeWindows(points, now);
    assert.equal(summary.windows["24h"].startPrice, 43000);
    assert.equal(summary.windows["24h"].direction, "up");
  });
});
