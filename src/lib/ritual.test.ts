import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { personalResultLine, ritualView } from "./ritual.ts";

const pubkey = "a".repeat(64);

describe("daily ritual", () => {
  it("shows no guess and a countdown before the lock", () => {
    const view = ritualView({
      now: new Date("2026-12-22T13:30:00.000Z"),
      pubkey,
      guesses: [],
      house1d: [],
      priceAvailable: true,
      streak: 0,
    });
    assert.equal(view.kind, "no-guess");
    assert.equal(view.beforeLock, true);
    assert.equal(view.guessed, false);
    assert.equal(view.countdownMs, 30 * 60 * 1000);
    assert.match(view.headline, /No guess/i);
  });

  it("records that a returning key already guessed before the lock", () => {
    const view = ritualView({
      now: new Date("2026-12-22T13:30:00.000Z"),
      pubkey,
      guesses: [{ windowId: "2026-12-22", horizon: "1d", pubkey, committedAt: "2026-12-22T12:00:00.000Z" }],
      house1d: [],
      priceAvailable: true,
      streak: 0,
    });
    assert.equal(view.guessed, true);
    assert.equal(view.beforeLock, true);
    assert.notEqual(view.kind, "hit");
    assert.notEqual(view.kind, "miss");
  });

  it("waits to settle after the lock when yesterday's guess is still open", () => {
    const view = ritualView({
      now: new Date("2026-12-22T15:00:00.000Z"),
      pubkey,
      guesses: [{ windowId: "2026-12-22", horizon: "1d", pubkey, committedAt: "2026-12-22T12:00:00.000Z" }],
      house1d: [{ callDate: "2026-12-22", hit: undefined }],
      priceAvailable: true,
      streak: 0,
    });
    assert.equal(view.kind, "waiting-settle");
    assert.equal(view.beforeLock, false);
    assert.match(view.headline, /Waiting to settle/i);
  });

  it("shows yesterday's hit without requiring another tap", () => {
    const view = ritualView({
      now: new Date("2026-12-22T15:00:00.000Z"),
      pubkey,
      guesses: [
        {
          windowId: "2026-12-21",
          horizon: "1d",
          pubkey,
          committedAt: "2026-12-21T12:00:00.000Z",
          scoredAt: "2026-12-22T14:00:00.000Z",
          hit: true,
        },
      ],
      house1d: [{ callDate: "2026-12-21", hit: false, settledAt: "2026-12-22T14:00:00.000Z" }],
      priceAvailable: true,
      streak: 4,
    });
    assert.equal(view.kind, "hit");
    assert.equal(view.headline, "You hit. Bot missed. Streak: 4.");
  });

  it("shows a miss after settlement", () => {
    const view = ritualView({
      now: new Date("2026-12-22T15:00:00.000Z"),
      pubkey,
      guesses: [
        {
          windowId: "2026-12-21",
          horizon: "1d",
          pubkey,
          committedAt: "2026-12-21T12:00:00.000Z",
          scoredAt: "2026-12-22T14:00:00.000Z",
          hit: false,
        },
      ],
      house1d: [{ callDate: "2026-12-21", hit: true, settledAt: "2026-12-22T14:00:00.000Z" }],
      priceAvailable: true,
      streak: 0,
    });
    assert.equal(view.kind, "miss");
    assert.equal(view.headline, "You missed. Bot hit. Streak: 0.");
  });

  it("shows price unavailable when settlement is due and the feed failed", () => {
    const view = ritualView({
      now: new Date("2026-12-22T15:00:00.000Z"),
      pubkey,
      guesses: [
        {
          windowId: "2026-12-21",
          horizon: "1d",
          pubkey,
          committedAt: "2026-12-21T12:00:00.000Z",
        },
      ],
      house1d: [{ callDate: "2026-12-21" }],
      priceAvailable: false,
      streak: 0,
    });
    assert.equal(view.kind, "price-unavailable");
    assert.match(view.headline, /Price unavailable/i);
  });

  it("formats the personal result line from the ticket", () => {
    assert.equal(personalResultLine(true, false, 4), "You hit. Bot missed. Streak: 4.");
  });
});
