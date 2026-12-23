import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { CORE_ENTRANT_IDS, FADE_ID } from "./algorithms.ts";
import { publishedCoreEntrants } from "./algorithm-scores.ts";
import { runDailyJob } from "./daily-job.ts";
import { houseLiveCalls } from "./house.ts";
import { loadStore } from "./store.ts";

const CORE_CALLS = CORE_ENTRANT_IDS.length * 4;

// 9:00 AM Eastern prices, by UTC instant.
const NINE_AM: Record<string, number> = {
  "2026-12-20T14:00:00.000Z": 46000,
  "2026-12-21T14:00:00.000Z": 44000,
  "2026-12-22T14:00:00.000Z": 45000,
  "2026-12-23T14:00:00.000Z": 44500,
  "2026-12-28T14:00:00.000Z": 45500,
  "2026-12-29T14:00:00.000Z": 47000,
};

async function priceAt(at: Date): Promise<number> {
  const known = NINE_AM[at.toISOString()];
  if (known != null) return known;
  if (at.toISOString().endsWith("T14:00:00.000Z") || at.toISOString().endsWith("T13:00:00.000Z")) {
    // Older 9 AM lookbacks for week/month/year calls.
    return 40000;
  }
  throw new Error(`asked for a price that is not at 9 AM: ${at.toISOString()}`);
}

const DAY_MS = 24 * 60 * 60 * 1000;
const history = Array.from({ length: 500 }, (_, i) => ({
  at: Date.parse("2026-12-30T00:00:00.000Z") - i * DAY_MS,
  price: 42000 + (i % 9) * 300,
}));

describe("runDailyJob", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "btc-updown-"));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  const run = (now: string) => runDailyJob({ now: new Date(now), dataDir: dir, priceAt, history });

  it("records four 9 AM Eastern calls with probabilities", async () => {
    const first = await run("2026-12-22T14:00:00.000Z");
    assert.equal(first.created.length, CORE_CALLS);
    const house = houseLiveCalls(first.created);
    assert.deepEqual(
      house.map((row) => row.horizon),
      ["1d", "7d", "30d", "365d"],
    );
    const day = house.find((row) => row.horizon === "1d");
    assert.equal(day?.callDate, "2026-12-22");
    assert.equal(day?.predicted, "up");
    assert.equal(day?.probabilityUp, 0.6136363636363636);
    assert.equal(day?.startPrice, 45000);
    assert.equal(day?.endsAt, "2026-12-23T14:00:00.000Z");
    const week = house.find((row) => row.horizon === "7d");
    assert.equal(week?.endsAt, "2026-12-29T14:00:00.000Z");
    assert.equal(first.settled.length, 0);
    assert.deepEqual(publishedCoreEntrants(first.created, "2026-12-22"), CORE_ENTRANT_IDS);
    const fadeDay = first.created.find((row) => row.algorithm === FADE_ID && row.horizon === "1d");
    const houseDay = house.find((row) => row.horizon === "1d");
    assert.ok(fadeDay);
    assert.ok(houseDay);
    assert.equal(fadeDay.probabilityUp, 1 - houseDay.probabilityUp);
    assert.notEqual(fadeDay.predicted, houseDay.predicted);
    for (const horizon of ["1d", "7d", "30d", "365d"] as const) {
      const fade = first.created.find((row) => row.algorithm === FADE_ID && row.horizon === horizon);
      const houseCall = house.find((row) => row.horizon === horizon);
      assert.ok(fade);
      assert.ok(houseCall);
      assert.equal(fade.probabilityUp, 1 - houseCall.probabilityUp);
    }
  });

  it("scores a 1-day call against the next 9 AM price", async () => {
    await run("2026-12-22T14:00:00.000Z");
    const second = await run("2026-12-23T14:00:00.000Z");
    const settledDay = second.settled.find(
      (row) => row.horizon === "1d" && row.callDate === "2026-12-22" && row.algorithm === "momentum-24h",
    );
    assert.equal(settledDay?.actual, "down");
    assert.equal(settledDay?.hit, false);
    assert.equal(settledDay?.endPrice, 44500);
    assert.equal(second.created.length, CORE_CALLS);
    assert.equal(houseLiveCalls(second.created).find((row) => row.horizon === "1d")?.predicted, "down");
  });

  it("settles a 7-day call at the 9 AM price on its end date", async () => {
    await run("2026-12-22T14:00:00.000Z");
    const later = await run("2026-12-29T14:00:00.000Z");
    const week = later.settled.find(
      (row) => row.horizon === "7d" && row.callDate === "2026-12-22" && row.algorithm === "momentum-7d",
    );
    assert.equal(week?.endPrice, 47000);
    assert.equal(week?.actual, "up");
    assert.equal(week?.hit, true);
  });

  it("scores and predicts from 9 AM prices when it runs hours late", async () => {
    await run("2026-12-22T14:00:00.000Z");
    const late = await run("2026-12-23T20:00:00.000Z");
    const settledDay = late.settled.find((row) => row.horizon === "1d" && row.algorithm === "momentum-24h");
    assert.equal(settledDay?.endPrice, 44500);
    const createdDay = houseLiveCalls(late.created).find((row) => row.horizon === "1d");
    assert.equal(createdDay?.startPrice, 44500);
    assert.equal(createdDay?.madeAt, "2026-12-23T20:00:00.000Z");
  });

  it("uses the opening 9 AM data when started just before the window ends", async () => {
    const { created } = await run("2026-12-22T13:50:00.000Z");
    const day = houseLiveCalls(created).find((row) => row.horizon === "1d");
    assert.equal(day?.callDate, "2026-12-21");
    assert.equal(day?.startPrice, 44000);
    assert.equal(day?.predicted, "down");
  });

  it("ignores prices from after 9:00 AM when publishing algorithm calls", async () => {
    const clean = await run("2026-12-22T14:00:00.000Z");
    const other = await mkdtemp(join(tmpdir(), "btc-updown-"));
    try {
      const leaked = await runDailyJob({
        now: new Date("2026-12-22T14:00:00.000Z"),
        dataDir: other,
        priceAt,
        history: [{ at: Date.parse("2026-12-22T15:00:00.000Z"), price: 1 }],
      });
      assert.deepEqual(
        houseLiveCalls(leaked.created).map((row) => [row.horizon, row.predicted, row.probabilityUp]),
        houseLiveCalls(clean.created).map((row) => [row.horizon, row.predicted, row.probabilityUp]),
      );
    } finally {
      await rm(other, { recursive: true, force: true });
    }
  });

  it("still makes the house calls without daily closes, and fills in the rest later", async () => {
    const now = new Date("2026-12-22T14:00:00.000Z");
    const partial = await runDailyJob({ now, dataDir: dir, priceAt });
    assert.deepEqual([...new Set(partial.created.map((row) => row.algorithm))].length, 6);
    assert.deepEqual(publishedCoreEntrants(partial.created, "2026-12-22"), ["always-up@1", "momentum@1", "fade@1"]);
    const { created } = await run("2026-12-22T14:02:00.000Z");
    assert.equal(created.length, 12);
    assert.deepEqual(publishedCoreEntrants((await loadStore(dir)).predictions, "2026-12-22"), CORE_ENTRANT_IDS);
  });

  it("does not open a second set of calls for the same 9 AM window", async () => {
    await run("2026-12-22T14:05:00.000Z");
    const again = await run("2026-12-22T18:00:00.000Z");
    assert.equal(again.created.length, 0);
    assert.equal((await loadStore(dir)).predictions.length, CORE_CALLS);
  });

  it("returns the same calls and scores when the job is repeated after settlement", async () => {
    await run("2026-12-22T14:00:00.000Z");
    const firstSettle = await run("2026-12-23T14:00:00.000Z");
    const snapshot = JSON.stringify((await loadStore(dir)).predictions);
    const again = await run("2026-12-23T18:00:00.000Z");
    assert.equal(again.created.length, 0);
    assert.equal(again.settled.length, 0);
    assert.equal(JSON.stringify((await loadStore(dir)).predictions), snapshot);
    assert.equal(firstSettle.settled.find((row) => row.horizon === "1d" && row.algorithm === "momentum-24h")?.hit, false);
  });
});
