import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  PREDICTION_HOUR_ET,
  PREDICTION_TIME_ZONE,
  currentPredictionWindow,
  formatCountdown,
  msUntilNextLock,
  nextPredictionInstant,
  windowForHorizon,
} from "./clock.ts";

describe("prediction clock", () => {
  it("uses 9 AM America/New_York so Eastern daylight time stays at 9 local", () => {
    assert.equal(PREDICTION_HOUR_ET, 9);
    assert.equal(PREDICTION_TIME_ZONE, "America/New_York");
  });

  it("opens the window at 9 AM Eastern and closes it at the next 9 AM", () => {
    // 2026-12-22 15:00 UTC is 10:00 AM EST, after that morning's 9 AM call.
    const window = currentPredictionWindow(new Date("2026-12-22T15:00:00.000Z"));
    assert.equal(window.id, "2026-12-22");
    assert.equal(window.start.toISOString(), "2026-12-22T14:00:00.000Z");
    assert.equal(window.end.toISOString(), "2026-12-23T14:00:00.000Z");
  });

  it("keeps yesterday's window open until 9 AM Eastern", () => {
    // 2026-12-22 13:30 UTC is 8:30 AM EST.
    const window = currentPredictionWindow(new Date("2026-12-22T13:30:00.000Z"));
    assert.equal(window.id, "2026-12-21");
    assert.equal(window.start.toISOString(), "2026-12-21T14:00:00.000Z");
    assert.equal(window.end.toISOString(), "2026-12-22T14:00:00.000Z");
  });

  it("schedules the next run at the coming 9 AM Eastern", () => {
    const next = nextPredictionInstant(new Date("2026-12-22T15:00:00.000Z"));
    assert.equal(next.toISOString(), "2026-12-23T14:00:00.000Z");
  });

  it("ends a 7-day call at 9 AM Eastern seven calendar days later", () => {
    const window = windowForHorizon(new Date("2026-12-22T15:00:00.000Z"), 7);
    assert.equal(window.id, "2026-12-22");
    assert.equal(window.start.toISOString(), "2026-12-22T14:00:00.000Z");
    assert.equal(window.end.toISOString(), "2026-12-29T14:00:00.000Z");
  });

  it("keeps 9 AM Eastern across the spring DST jump", () => {
    // 2026-03-07 is still EST; 2026-03-08 is EDT.
    const oneDay = windowForHorizon(new Date("2026-03-07T15:00:00.000Z"), 1);
    assert.equal(oneDay.start.toISOString(), "2026-03-07T14:00:00.000Z");
    assert.equal(oneDay.end.toISOString(), "2026-03-08T13:00:00.000Z");
  });

  it("counts down to 9 AM Eastern on both sides of the spring DST jump", () => {
    // 8:00 AM EST on 2026-03-07 is 13:00 UTC; 9:00 AM EST is 14:00 UTC.
    assert.equal(msUntilNextLock(new Date("2026-03-07T13:00:00.000Z")), 60 * 60 * 1000);
    // After the jump, 8:00 AM EDT on 2026-03-08 is 12:00 UTC; 9:00 AM EDT is 13:00 UTC.
    assert.equal(msUntilNextLock(new Date("2026-03-08T12:00:00.000Z")), 60 * 60 * 1000);
    // 10:00 AM EST on 2026-03-07 to 9:00 AM EDT the next morning is 22 hours, not 23.
    assert.equal(msUntilNextLock(new Date("2026-03-07T15:00:00.000Z")), 22 * 60 * 60 * 1000);
  });

  it("counts down to 9 AM Eastern across the fall DST change", () => {
    // 2026-11-01 clocks fall back. 8:00 AM EST is 13:00 UTC.
    assert.equal(msUntilNextLock(new Date("2026-11-01T13:00:00.000Z")), 60 * 60 * 1000);
    // 10:00 AM EDT on 2026-10-31 to 9:00 AM EST the next morning is 24 hours, not 23.
    assert.equal(msUntilNextLock(new Date("2026-10-31T14:00:00.000Z")), 24 * 60 * 60 * 1000);
  });

  it("formats a live countdown in hours, minutes and seconds", () => {
    assert.equal(formatCountdown(22 * 60 * 60 * 1000 + 5 * 60 * 1000 + 7 * 1000), "22h 05m 07s");
    assert.equal(formatCountdown(0), "0h 00m 00s");
  });
});
