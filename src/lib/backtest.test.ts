import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { backtestHorizons, type DailyClose } from "./backtest.ts";
import { summarizeLiveAndBacktest } from "./score.ts";

const closes: DailyClose[] = [
  { date: "2026-01-01", close: 100 },
  { date: "2026-01-02", close: 110 },
  { date: "2026-01-03", close: 105 },
  { date: "2026-01-04", close: 120 },
  { date: "2026-01-05", close: 90 },
];

describe("backtestHorizons", () => {
  it("scores the momentum rule on daily UTC closes and reports sample size", () => {
    const result = backtestHorizons(closes, ["1d"]);
    const day = result["1d"];
    // Day 2: rose 100->110, call up, next close 105, miss
    // Day 3: fell 110->105, call down, next close 120, miss
    // Day 4: rose 105->120, call up, next close 90, miss
    assert.equal(day.settled, 3);
    assert.equal(day.hitRate, 0);
    assert.equal(day.alwaysUp.hitRate, 1 / 3);
    assert.equal(day.source, "backtest");
  });

  it("uses horizon-length momentum for a 2-day call", () => {
    const result = backtestHorizons(
      [
        { date: "2026-01-01", close: 100 },
        { date: "2026-01-02", close: 90 },
        { date: "2026-01-03", close: 110 },
        { date: "2026-01-04", close: 80 },
        { date: "2026-01-05", close: 120 },
      ],
      ["1d"],
    );
    assert.equal(result["1d"].settled, 3);
    const week = backtestHorizons(
      [
        { date: "2026-01-01", close: 100 },
        { date: "2026-01-02", close: 90 },
        { date: "2026-01-03", close: 110 },
        { date: "2026-01-04", close: 80 },
        { date: "2026-01-05", close: 120 },
        { date: "2026-01-06", close: 70 },
        { date: "2026-01-07", close: 130 },
        { date: "2026-01-08", close: 60 },
        { date: "2026-01-09", close: 140 },
        { date: "2026-01-10", close: 150 },
        { date: "2026-01-11", close: 160 },
        { date: "2026-01-12", close: 170 },
        { date: "2026-01-13", close: 180 },
        { date: "2026-01-14", close: 190 },
        { date: "2026-01-15", close: 200 },
      ],
      ["7d"],
    );
    // 2026-01-08 vs 2026-01-01: 60 < 100, call down; 2026-01-15 close 200 is up, miss
    assert.equal(week["7d"].settled, 1);
    assert.equal(week["7d"].hitRate, 0);
    assert.equal(week["7d"].alwaysUp.hitRate, 1);
  });
});

describe("summarizeLiveAndBacktest", () => {
  it("never mixes live and backtested scores into one number", () => {
    const mixed = summarizeLiveAndBacktest({
      live: [
        {
          id: "live-1",
          predicted: "up",
          actual: "up",
          hit: true,
          startPrice: 1,
          endPrice: 2,
          probabilityUp: 0.6,
          source: "live",
          horizon: "1d",
        },
      ],
      backtest: [
        {
          id: "bt-1",
          predicted: "down",
          actual: "up",
          hit: false,
          startPrice: 1,
          endPrice: 2,
          probabilityUp: 0.4,
          source: "backtest",
          horizon: "1d",
        },
      ],
    });
    assert.equal(mixed.live.settled, 1);
    assert.equal(mixed.live.hitRate, 1);
    assert.equal(mixed.backtest.settled, 1);
    assert.equal(mixed.backtest.hitRate, 0);
    assert.notEqual(mixed.live.hitRate, mixed.backtest.hitRate);
  });
});
