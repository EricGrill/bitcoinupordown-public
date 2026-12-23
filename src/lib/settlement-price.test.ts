import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fetchExchangePriceAt, fetchMedianPriceAt, medianPrice, SettlementPriceError } from "./settlement-price.ts";

const NINE = Date.parse("2026-12-22T14:00:00.000Z");

function coinbaseCandles(close: number) {
  return [[NINE / 1000 - 60, 0, 0, 0, close, 1]];
}

describe("medianPrice", () => {
  it("returns the middle price of three exchanges", () => {
    assert.equal(medianPrice([45110, 45090, 45100]), 45100);
  });

  it("averages the two middle prices when four exchanges remain", () => {
    assert.equal(medianPrice([1, 2, 3, 4]), 2.5);
  });
});

describe("fetchMedianPriceAt", () => {
  it("uses the median of the exchanges that returned a price", async (t) => {
    t.mock.method(globalThis, "fetch", async (url: string) => {
      if (String(url).includes("coinbase")) return Response.json(coinbaseCandles(100));
      if (String(url).includes("bitstamp")) {
        return Response.json({ data: { ohlc: [{ timestamp: String(NINE / 1000 - 60), close: "130" }] } });
      }
      if (String(url).includes("bitfinex")) return Response.json([[NINE - 60_000, 0, 110, 0, 0, 1]]);
      if (String(url).includes("gemini")) return Response.json([[NINE - 60_000, 0, 0, 0, 120, 1]]);
      return new Response("", { status: 404 });
    });
    const scored = await fetchMedianPriceAt(new Date(NINE));
    assert.equal(scored.price, 115);
    assert.equal(scored.quotes.length, 4);
  });

  it("drops a missing exchange and still scores when three remain", async (t) => {
    t.mock.method(globalThis, "fetch", async (url: string) => {
      if (String(url).includes("coinbase")) return new Response("", { status: 503 });
      if (String(url).includes("bitstamp")) {
        return Response.json({ data: { ohlc: [{ timestamp: String(NINE / 1000 - 60), close: "90" }] } });
      }
      if (String(url).includes("bitfinex")) return Response.json([[NINE - 60_000, 0, 100, 0, 0, 1]]);
      if (String(url).includes("gemini")) return Response.json([[NINE - 60_000, 0, 0, 0, 110, 1]]);
      return new Response("", { status: 404 });
    });
    const scored = await fetchMedianPriceAt(new Date(NINE));
    assert.equal(scored.price, 100);
    assert.deepEqual(scored.missing, ["coinbase", "kraken"]);
  });

  it("refuses to settle when fewer than three exchanges remain", async (t) => {
    t.mock.method(globalThis, "fetch", async (url: string) => {
      if (String(url).includes("coinbase")) return Response.json(coinbaseCandles(100));
      if (String(url).includes("bitstamp")) {
        return Response.json({ data: { ohlc: [{ timestamp: String(NINE / 1000 - 60), close: "101" }] } });
      }
      return new Response("", { status: 503 });
    });
    await assert.rejects(() => fetchMedianPriceAt(new Date(NINE)), SettlementPriceError);
  });

  it("uses Kraken's last trade at or before the minute, across pages", async (t) => {
    const trade = (ms: number, price: string) => [price, "0.1", ms / 1000, "b", "m", ""];
    let page = 0;
    t.mock.method(globalThis, "fetch", async () => {
      page += 1;
      const rows =
        page === 1
          ? Array.from({ length: 1000 }, () => trade(NINE - 60_000, "1"))
          : [trade(NINE - 5, "45104.5"), trade(NINE + 5, "999")];
      return Response.json({ error: [], result: { XXBTZUSD: rows, last: "123" } });
    });
    assert.equal(await fetchExchangePriceAt("kraken", new Date(NINE)), 45104.5);
    assert.equal(page, 2);
  });

  it("ignores a price more than 15 minutes old", async (t) => {
    t.mock.method(globalThis, "fetch", async () => Response.json([[NINE - 20 * 60_000, 0, 0, 0, 1, 1]]));
    await assert.rejects(fetchExchangePriceAt("gemini", new Date(NINE)), /no Bitcoin price/);
  });
});
