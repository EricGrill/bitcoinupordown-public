import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildStatusPayload } from "../../lib/status.ts";
import type { PricePoint } from "../../lib/windows.ts";

const hour = 60 * 60 * 1000;
const now = Date.parse("2026-12-22T15:00:00.000Z");

describe("buildStatusPayload", () => {
  it("exposes up/down for 24h, week, month, and year", () => {
    const prices: PricePoint[] = [
      { t: now - 365 * 24 * hour, price: 30000 },
      { t: now - 30 * 24 * hour, price: 47000 },
      { t: now - 7 * 24 * hour, price: 46000 },
      { t: now - 24 * hour, price: 44000 },
      { t: now, price: 45000 },
    ];
    const payload = buildStatusPayload(prices, now);
    assert.equal(payload.asset, "BTC");
    assert.equal(payload.windows["24h"].direction, "up");
    assert.equal(payload.windows["7d"].direction, "down");
    assert.equal(payload.windows["30d"].direction, "down");
    assert.equal(payload.windows["365d"].direction, "up");
    assert.equal(payload.windows["24h"].down, false);
    assert.equal(payload.windows["7d"].down, true);
  });
});
