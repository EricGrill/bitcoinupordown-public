import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { dvolAtOrBefore, dvolPoint } from "./options-odds.ts";

describe("options odds", () => {
  it("does not use a day's closing volatility until that day has ended", () => {
    const midnight = Date.parse("2026-12-22T00:00:00.000Z");
    const points = [
      dvolPoint([midnight - 24 * 60 * 60 * 1000, 70, 71, 64, 65]),
      dvolPoint([midnight, 65, 99, 65, 99]),
    ];
    assert.equal(dvolAtOrBefore(points, new Date("2026-12-22T14:00:00.000Z"))?.impliedVolPct, 65);
  });

  it("never uses a DVOL print from after 9:00 AM", () => {
    const asOf = new Date("2026-12-22T14:00:00.000Z");
    const surface = dvolAtOrBefore(
      [
        { at: asOf.getTime() - 60_000, impliedVolPct: 48 },
        { at: asOf.getTime() + 60_000, impliedVolPct: 99 },
      ],
      asOf,
    );
    assert.equal(surface?.impliedVolPct, 48);
  });
});
