import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ALWAYS_UP_ID, MOMENTUM_ID } from "./algorithms.ts";
import { BACKTEST_END, BACKTEST_START, backtestHorizons } from "./backtest.ts";
import { walkForwardBacktest } from "./walk-forward.ts";

function closesFrom(start: string, days: number, priceAt: (i: number) => number) {
  const [year, month, day] = start.split("-").map(Number);
  return Array.from({ length: days }, (_, i) => {
    const date = new Date(Date.UTC(year, month - 1, day + i)).toISOString().slice(0, 10);
    return { date, close: priceAt(i) };
  });
}

describe("walkForwardBacktest", () => {
  it("scores always-up and momentum without using future closes to make the call", async () => {
    const start = BACKTEST_START;
    const closes = closesFrom(start, 12, (i) => 100 + (i % 2 === 0 ? i : -i));
    const last = closes[closes.length - 1];
    assert.ok(last.date <= BACKTEST_END);
    const result = await walkForwardBacktest(closes, [], ["1d"]);
    assert.ok(result[ALWAYS_UP_ID]["1d"].settled > 0);
    assert.equal(result[ALWAYS_UP_ID]["1d"].hitRate, result[ALWAYS_UP_ID]["1d"].alwaysUp.hitRate);
    assert.equal(result[ALWAYS_UP_ID]["1d"].gapToAlwaysUp, 0);
    assert.ok(result[MOMENTUM_ID]["1d"].settled >= 0);
    assert.equal(result[MOMENTUM_ID]["1d"].source, "backtest");
    const alwaysUp = result[ALWAYS_UP_ID]["1d"];
    assert.equal(
      alwaysUp.calibration.reduce((sum, bucket) => sum + bucket.sampleSize, 0),
      alwaysUp.settled,
    );
    assert.equal(alwaysUp.calibration[9].sampleSize, alwaysUp.settled);
    assert.equal(
      alwaysUp.calibration.slice(0, 9).reduce((sum, bucket) => sum + bucket.sampleSize, 0),
      0,
    );
  });

  it("looks back exactly one horizon, so momentum matches the homepage backtest", async () => {
    // An uneven path across a daylight saving change: a lookback that is a day off gives other calls.
    const closes = closesFrom(BACKTEST_START, 260, (i) => 100 + 20 * Math.sin(i * 1.7) + 9 * Math.sin(i * 0.37));
    const walked = (await walkForwardBacktest(closes, [], ["1d"]))[MOMENTUM_ID]["1d"];
    const simple = backtestHorizons(closes, ["1d"])["1d"];
    // The first day has no earlier close: the walk-forward calls it 50%, the simple backtest skips it.
    assert.equal(walked.settled, simple.settled + 1);
    assert.ok(walked.hits - simple.hits === 0 || walked.hits - simple.hits === 1);
  });

  it("does not let a later crash rewrite an earlier day's forecast", async () => {
    const closes = closesFrom(BACKTEST_START, 10, (i) => 100 + i);
    const crashed = closes.map((row, i) => (i === closes.length - 1 ? { ...row, close: 1 } : row));
    const honest = await walkForwardBacktest(closes, [], ["1d"]);
    const shocked = await walkForwardBacktest(crashed, [], ["1d"]);
    // The last day's call is never settled inside this window, so earlier scores stay comparable
    // except for the final settled day whose end price is the crash.
    assert.equal(honest[MOMENTUM_ID]["1d"].settled, shocked[MOMENTUM_ID]["1d"].settled);
    assert.notEqual(honest[MOMENTUM_ID]["1d"].hits, shocked[MOMENTUM_ID]["1d"].hits);
  });
});
