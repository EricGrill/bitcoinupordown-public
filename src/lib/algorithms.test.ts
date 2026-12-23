import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ALWAYS_UP_ID,
  BLEND_ID,
  CORE_ENTRANT_IDS,
  FADE_ID,
  LookaheadError,
  ML_ID,
  MOMENTUM_ID,
  OPTIONS_ID,
  VOLATILITY_ID,
  blendProbabilities,
  prepareInput,
  runAlgorithms,
  trainingSamples,
  type AlgorithmInput,
} from "./algorithms.ts";
import { HORIZONS } from "./horizons.ts";

const AS_OF = new Date("2026-12-22T14:00:00.000Z");

function history(extra: AlgorithmInput["history"] = []): AlgorithmInput["history"] {
  return [
    { at: Date.parse("2025-12-22T14:00:00.000Z"), price: 30000 },
    { at: Date.parse("2026-11-22T14:00:00.000Z"), price: 40000 },
    { at: Date.parse("2026-12-15T14:00:00.000Z"), price: 42000 },
    { at: Date.parse("2026-12-21T14:00:00.000Z"), price: 44000 },
    { at: AS_OF.getTime(), price: 45000 },
    ...extra,
  ];
}

describe("algorithm interface", () => {
  it("returns a probability for every horizon from data available at 9:00 AM", () => {
    const forecasts = runAlgorithms({
      asOf: AS_OF,
      startPrice: 45000,
      history: history(),
      options: { asOf: AS_OF.getTime(), impliedVolPct: 55, source: "test" },
    });
    assert.deepEqual(
      forecasts.map((row) => row.id),
      [ALWAYS_UP_ID, MOMENTUM_ID, FADE_ID, VOLATILITY_ID, ML_ID, BLEND_ID, OPTIONS_ID],
    );
    assert.equal(CORE_ENTRANT_IDS.length, 6);
    assert.ok(CORE_ENTRANT_IDS.includes(FADE_ID));
    for (const forecast of forecasts) {
      for (const horizon of HORIZONS) {
        const probability = forecast.probabilities[horizon.id];
        assert.equal(typeof probability, "number");
        assert.ok(probability >= 0 && probability <= 1);
      }
    }
    assert.equal(forecasts.find((row) => row.id === ALWAYS_UP_ID)?.probabilities["1d"], 1);
  });

  it("fails if an algorithm can see data from after 9:00 AM", () => {
    const leaked: AlgorithmInput = {
      asOf: AS_OF,
      startPrice: 45000,
      history: history([{ at: AS_OF.getTime() + 60 * 60 * 1000, price: 1 }]),
    };
    assert.throws(() => runAlgorithms(leaked), LookaheadError);
    assert.throws(
      () =>
        runAlgorithms({
          asOf: AS_OF,
          startPrice: 45000,
          history: history(),
          options: { asOf: AS_OF.getTime() + 1, impliedVolPct: 80, source: "future" },
        }),
      /after 9:00 AM/,
    );
  });

  it("strips future prices so a post-9 AM crash cannot change the published calls", () => {
    const clean = runAlgorithms({ asOf: AS_OF, startPrice: 45000, history: history() });
    const piped = runAlgorithms(
      prepareInput({
        asOf: AS_OF,
        startPrice: 45000,
        history: history([{ at: AS_OF.getTime() + 60 * 60 * 1000, price: 1 }]),
      }),
    );
    assert.deepEqual(piped, clean);
  });

  it("never trains the machine-learning model on a label that settles after 9:00 AM", () => {
    const closes = [];
    for (let i = 0; i < 50; i += 1) {
      const at = Date.parse("2026-10-01T14:00:00.000Z") + i * 24 * 60 * 60 * 1000;
      closes.push({ at, price: 40000 + i * 10 });
    }
    const asOf = new Date(closes[40].at);
    const samples = trainingSamples(closes, asOf, 1);
    const lastTrainDay = new Date(closes[39].at).toISOString().slice(0, 10);
    const asOfDay = asOf.toISOString().slice(0, 10);
    assert.ok(samples.length > 0);
    assert.ok(lastTrainDay < asOfDay);
    const leaked = trainingSamples(
      [...closes, { at: asOf.getTime() + 24 * 60 * 60 * 1000, price: 1 }],
      asOf,
      1,
    );
    assert.equal(leaked.length, samples.length);
  });

  it("publishes fade@1 as 1 minus the house momentum probability on every horizon", () => {
    const forecasts = runAlgorithms({
      asOf: AS_OF,
      startPrice: 45000,
      history: history(),
    });
    const momentum = forecasts.find((row) => row.id === MOMENTUM_ID);
    const fade = forecasts.find((row) => row.id === FADE_ID);
    assert.ok(momentum);
    assert.ok(fade);
    for (const horizon of HORIZONS) {
      const houseProbability: number = momentum.probabilities[horizon.id];
      const fadeProbability: number = fade.probabilities[horizon.id];
      assert.equal(fadeProbability, 1 - houseProbability);
      assert.notEqual(fadeProbability >= 0.5, houseProbability >= 0.5);
    }
  });

  it("keeps blend@1 as the average of the original entrants and leaves fade out", () => {
    const input = {
      asOf: AS_OF,
      startPrice: 45000,
      history: history(),
      options: { asOf: AS_OF.getTime(), impliedVolPct: 55, source: "test" },
    };
    const forecasts = runAlgorithms(input);
    const byId = Object.fromEntries(forecasts.map((row) => [row.id, row.probabilities]));
    const expected = blendProbabilities([
      byId[ALWAYS_UP_ID],
      byId[MOMENTUM_ID],
      byId[VOLATILITY_ID],
      byId[ML_ID],
      byId[OPTIONS_ID],
    ]);
    assert.deepEqual(byId[BLEND_ID], expected);
    const withFade = blendProbabilities([
      byId[ALWAYS_UP_ID],
      byId[MOMENTUM_ID],
      byId[FADE_ID],
      byId[VOLATILITY_ID],
      byId[ML_ID],
      byId[OPTIONS_ID],
    ]);
    assert.notDeepEqual(byId[BLEND_ID], withFade);
  });
});
