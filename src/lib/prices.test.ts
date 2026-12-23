import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { candlesToPoints } from "./prices.ts";

describe("candlesToPoints", () => {
  it("converts Coinbase candles to oldest-first close prices stamped at each candle's end", () => {
    const points = candlesToPoints([
      [200, 1, 2, 1.5, 1.8, 10],
      [100, 1, 2, 1.2, 1.4, 11],
    ], 60_000);
    assert.deepEqual(points, [
      { t: 160_000, price: 1.4 },
      { t: 260_000, price: 1.8 },
    ]);
  });
});
