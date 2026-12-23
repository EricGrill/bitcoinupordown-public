import assert from "node:assert/strict";
import { it } from "node:test";
import { FADE_ID, HOUSE_ENTRANTS } from "./algorithms.ts";
import { BACKTEST_END, BACKTEST_START } from "./backtest.ts";
import { WALK_FORWARD_RANGE, WALK_FORWARD_SCORES } from "./walk-forward-live.ts";

it("ships saved backtest scores for every current algorithm version (run npm run backtest if this fails)", () => {
  assert.deepEqual(
    Object.keys(WALK_FORWARD_SCORES).sort(),
    HOUSE_ENTRANTS.map((row) => row.id)
      .filter((id) => id !== FADE_ID)
      .sort(),
  );
  assert.equal(WALK_FORWARD_SCORES[FADE_ID], undefined);
  assert.deepEqual(WALK_FORWARD_RANGE, { start: BACKTEST_START, end: BACKTEST_END });
  for (const horizons of Object.values(WALK_FORWARD_SCORES)) {
    for (const score of Object.values(horizons)) {
      assert.equal(score.calibration.length, 10);
      assert.equal(
        score.calibration.reduce((sum, bucket) => sum + bucket.sampleSize, 0),
        score.settled,
      );
    }
  }
});
