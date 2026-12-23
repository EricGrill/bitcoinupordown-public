import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { houseChallengeCopy } from "./challenge.ts";
import { WALK_FORWARD_SCORES } from "./walk-forward-live.ts";

describe("house challenge headline", () => {
  it("takes the 1-day house number from the saved backtest and calls a sub-50% bot worse than a coin flip", () => {
    const saved = WALK_FORWARD_SCORES["momentum@1"]["1d"];
    const alwaysUp = WALK_FORWARD_SCORES["always-up@1"]["1d"];
    assert.ok(saved.hitRate != null && saved.hitRate < 0.5);
    const copy = houseChallengeCopy({
      hitRate: saved.hitRate,
      hits: saved.hits,
      settled: saved.settled,
      alwaysUpHitRate: alwaysUp.hitRate,
    });
    assert.match(copy.headline, /worse than a coin flip/i);
    assert.match(copy.headline, /can you beat it/i);
    assert.match(copy.detail, /backtest/i);
    assert.match(copy.detail, new RegExp(`${(saved.hitRate * 100).toFixed(1)}%`));
    assert.match(copy.detail, new RegExp(`${saved.hits.toLocaleString("en-US")} of ${saved.settled.toLocaleString("en-US")}`));
    assert.doesNotMatch(copy.headline, /47\.3%/);
    assert.doesNotMatch(copy.detail, /trading edge/i);
  });

  it("changes the headline when the saved 1-day backtest is above 50%", () => {
    const copy = houseChallengeCopy({
      hitRate: 0.55,
      hits: 2144,
      settled: 3898,
      alwaysUpHitRate: 0.5208,
    });
    assert.doesNotMatch(copy.headline, /worse than a coin flip/i);
    assert.match(copy.headline, /can you beat it/i);
    assert.match(copy.detail, /backtest/i);
    assert.match(copy.detail, /55\.0%/);
  });
});
