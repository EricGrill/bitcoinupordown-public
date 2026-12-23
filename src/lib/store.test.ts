import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { loadStore, saveStore, storeDbPath } from "./store.ts";

describe("prediction store", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "btc-store-"));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("keeps existing JSON history when moving to SQLite", async () => {
    await writeFile(
      join(dir, "predictions.json"),
      JSON.stringify({
        predictions: [
          {
            id: "2026-12-21",
            predicted: "down",
            algorithm: "momentum-24h",
            startPrice: 44000,
            startedAt: "2026-12-21T14:00:00.000Z",
            endsAt: "2026-12-22T14:00:00.000Z",
            change24hPct: -4.3478260869565215,
            madeAt: "2026-12-21T14:05:00.000Z",
          },
        ],
      }),
    );

    const store = await loadStore(dir);
    assert.equal(store.predictions.length, 1);
    assert.equal(store.predictions[0].id, "2026-12-21");
    assert.equal(store.predictions[0].predicted, "down");
    assert.equal(store.predictions[0].horizon, "1d");
    assert.equal(store.predictions[0].source, "live");
    assert.equal(store.predictions[0].callDate, "2026-12-21");
    assert.ok(store.predictions[0].probabilityUp != null);

    const again = await loadStore(dir);
    assert.equal(again.predictions.length, 1);
    await readFile(storeDbPath(dir));
  });

  it("round-trips live calls through SQLite", async () => {
    await saveStore(dir, {
      predictions: [
        {
          id: "2026-12-22:1d",
          callDate: "2026-12-22",
          horizon: "1d",
          source: "live",
          predicted: "up",
          probabilityUp: 0.58,
          algorithm: "momentum-24h",
          startPrice: 45000,
          startedAt: "2026-12-22T14:00:00.000Z",
          endsAt: "2026-12-23T14:00:00.000Z",
          change24hPct: 2.27,
        },
      ],
    });
    const store = await loadStore(dir);
    assert.equal(store.predictions[0].probabilityUp, 0.58);
    assert.equal(store.predictions[0].horizon, "1d");
  });
});
