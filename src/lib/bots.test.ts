import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ApiData } from "./api-store.ts";
import { ApiError, buildLeaderboard, openEntryWindow, registerBot, scoreBotCalls, submitCall } from "./bots.ts";
import type { StoredPrediction } from "./store.ts";

const empty = (): ApiData => ({ keys: [], bots: [], calls: [] });

function settled(id: string, startPrice: number, endPrice: number, predicted: "up" | "down"): StoredPrediction {
  const actual = endPrice > startPrice ? "up" : endPrice < startPrice ? "down" : "flat";
  return {
    id,
    predicted,
    algorithm: "momentum-24h",
    startPrice,
    startedAt: `${id}T14:00:00.000Z`,
    endsAt: "",
    change24hPct: 0,
    endPrice,
    actual,
    hit: actual === predicted,
    settledAt: "x",
    horizon: "1d",
    probabilityUp: 0.5,
    source: "live",
    callDate: id,
  };
}

describe("openEntryWindow", () => {
  it("before 9:00 AM Eastern, entries go to today's window and lock at 9:00", () => {
    const window = openEntryWindow(new Date("2026-12-22T13:59:00.000Z")); // 8:59 AM EST
    assert.equal(window.id, "2026-12-22");
    assert.equal(window.locksAt, "2026-12-22T14:00:00.000Z");
    assert.equal(window.end, "2026-12-23T14:00:00.000Z");
  });

  it("from 9:00 AM Eastern, today's window is locked and entries go to tomorrow", () => {
    assert.equal(openEntryWindow(new Date("2026-12-22T14:00:00.000Z")).id, "2026-12-23");
    assert.equal(openEntryWindow(new Date("2026-12-22T20:00:00.000Z")).id, "2026-12-23");
  });

  it("follows daylight saving time", () => {
    const window = openEntryWindow(new Date("2026-07-01T12:00:00.000Z")); // 8:00 AM EDT
    assert.equal(window.id, "2026-07-01");
    assert.equal(window.locksAt, "2026-07-01T13:00:00.000Z");
  });
});

describe("registerBot", () => {
  const now = new Date("2026-12-22T12:00:00.000Z");

  it("registers a bot under the key", () => {
    const data = empty();
    const bot = registerBot(data, "k1", { name: "Coin Flipper", homepage: "https://example.com" }, now);
    assert.match(bot.id, /^bot_[0-9a-f]{16}$/);
    assert.equal(bot.ownerKeyId, "k1");
    assert.equal(data.bots.length, 1);
  });

  it("rejects bad or taken names and too many bots", () => {
    const data = empty();
    assert.throws(() => registerBot(data, "k1", { name: "x" }, now), ApiError);
    assert.throws(() => registerBot(data, "k1", { name: "<script>" }, now), ApiError);
    assert.throws(() => registerBot(data, "k1", { name: "momentum-24h" }, now), /already exists/);
    assert.throws(() => registerBot(data, "k1", { name: "ok bot", homepage: "javascript:alert(1)" }, now), /http/);
    registerBot(data, "k1", { name: "Alpha" }, now);
    assert.throws(() => registerBot(data, "k2", { name: "alpha" }, now), /already exists/);
    for (const name of ["B2", "C3", "D4", "E5"].map((n) => `bot ${n}`)) registerBot(data, "k1", { name }, now);
    assert.throws(() => registerBot(data, "k1", { name: "bot F6" }, now), /at most 5/);
  });
});

describe("submitCall", () => {
  const before = new Date("2026-12-22T13:00:00.000Z"); // 8:00 AM EST

  it("records one call per bot per window and lets the owner change it before the lock", () => {
    const data = empty();
    const bot = registerBot(data, "k1", { name: "Alpha" }, before);
    assert.equal(submitCall(data, "k1", bot.id, { call: "up" }, before).windowId, "2026-12-22");
    submitCall(data, "k1", bot.id, { call: "down" }, new Date("2026-12-22T13:59:59.000Z"));
    assert.equal(data.calls.length, 1);
    assert.equal(data.calls[0].call, "down");
  });

  it("refuses a locked window, other owners and bad calls", () => {
    const data = empty();
    const bot = registerBot(data, "k1", { name: "Alpha" }, before);
    const after = new Date("2026-12-22T14:00:00.000Z");
    assert.throws(() => submitCall(data, "k1", bot.id, { call: "up", windowId: "2026-12-22" }, after), /not open/);
    assert.equal(submitCall(data, "k1", bot.id, { call: "up" }, after).windowId, "2026-12-23");
    assert.throws(() => submitCall(data, "k2", bot.id, { call: "up" }, before), /does not own/);
    assert.throws(() => submitCall(data, "k1", bot.id, { call: "sideways" }, before), /"up" or "down"/);
    assert.throws(() => submitCall(data, "k1", "bot_missing", { call: "up" }, before), /no bot/);
  });
});

describe("leaderboard", () => {
  it("scores bots against the same 9 AM prices as the house call and ranks everyone", () => {
    const data = empty();
    const now = new Date("2026-12-20T12:00:00.000Z");
    const alpha = registerBot(data, "k1", { name: "Alpha" }, now);
    const beta = registerBot(data, "k2", { name: "Beta" }, now);
    data.calls.push(
      { botId: alpha.id, windowId: "2026-12-20", call: "up", submittedAt: "" },
      { botId: alpha.id, windowId: "2026-12-21", call: "down", submittedAt: "" },
      { botId: alpha.id, windowId: "2026-12-22", call: "up", submittedAt: "" },
      { botId: beta.id, windowId: "2026-12-20", call: "down", submittedAt: "" },
    );
    const predictions = [
      settled("2026-12-20", 100, 110, "down"), // went up
      settled("2026-12-21", 110, 105, "up"), // went down
      { ...settled("2026-12-22", 105, 0, "up"), endPrice: undefined, actual: undefined, hit: undefined, settledAt: undefined },
    ];

    // Longer horizons must not leak into the 1-day scores.
    predictions.push({ ...settled("2026-12-20", 100, 90, "up"), id: "2026-12-20:7d", horizon: "7d" });

    const calls = scoreBotCalls(data, alpha.id, predictions);
    assert.deepEqual(calls.map((row) => row.hit), [null, true, true]);

    const board = buildLeaderboard(data, predictions);
    assert.deepEqual(board.map((row) => [row.rank, row.name, row.hits, row.settled, row.pending]), [
      [1, "Alpha", 2, 2, 1],
      [2, "24-hour momentum", 0, 2, 1],
      [3, "Beta", 0, 1, 0],
      [4, "The crowd", 0, 0, 0],
    ]);
    assert.equal(board[0].hitRate, 1);
    assert.equal(board[0].kind, "bot");
  });
});
