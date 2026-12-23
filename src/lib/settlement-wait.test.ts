import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  loadSettlementWaits,
  nextSettlementRetryIn,
  recordSettlementWait,
  saveSettlementWaits,
  settlementHealth,
  waitingForPricesText,
  withSettlementWait,
  type SettlementWaitBook,
} from "./settlement-wait.ts";

const NOW = new Date("2026-12-24T14:00:00.000Z");
const AT = new Date("2026-12-24T14:00:00.000Z");

function twoExchangeWaits(): SettlementWaitBook {
  const waits: SettlementWaitBook = {};
  recordSettlementWait(
    waits,
    "2026-12-23",
    AT,
    [
      { exchange: "coinbase", price: 45000 },
      { exchange: "kraken", price: 45100 },
    ],
    ["bitstamp", "bitfinex", "gemini"],
    NOW,
  );
  return waits;
}

describe("settlement waiting state", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "btc-quorum-wait-"));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("persists and names answered and missing exchanges", async () => {
    const waits = twoExchangeWaits();
    await saveSettlementWaits(dir, waits);
    const loaded = await loadSettlementWaits(dir);
    assert.deepEqual(loaded, waits);
    assert.equal(
      waitingForPricesText(Object.values(loaded)[0]),
      "Waiting for prices: 2 of 5 exchanges answered (Coinbase, Kraken). Missing: Bitstamp, Bitfinex, Gemini. Retrying every 5 min.",
    );
    assert.equal(nextSettlementRetryIn(loaded, NOW), 5 * 60_000);
  });

  it("adds waiting_quorum and its quotes to a prediction", () => {
    const row = withSettlementWait(
      {
        id: "2026-12-23:1d",
        callDate: "2026-12-23",
        endsAt: AT.toISOString(),
      },
      twoExchangeWaits(),
    );
    assert.equal(row.status, "waiting_quorum");
    assert.equal(row.quotes?.length, 2);
    assert.deepEqual(row.missing, ["bitstamp", "bitfinex", "gemini"]);
  });

  it("keeps health green before the deadline and turns it red after 6 hours", () => {
    const waits = twoExchangeWaits();
    const waiting = settlementHealth(waits, new Date(NOW.getTime() + 6 * 60 * 60_000 - 1));
    assert.equal(waiting.ok, true);
    assert.equal(waiting.status, "waiting_quorum");
    const stalled = settlementHealth(waits, new Date(NOW.getTime() + 6 * 60 * 60_000));
    assert.equal(stalled.ok, false);
    assert.equal(stalled.status, "stalled");
    assert.equal(stalled.waiting[0].missing.length, 3);
  });
});
