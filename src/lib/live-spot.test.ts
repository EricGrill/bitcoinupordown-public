import assert from "node:assert/strict";
import { afterEach, it, mock } from "node:test";
import { fetchLiveSpotUsd } from "./prices.ts";

afterEach(() => mock.restoreAll());

it("shares one live price for a minute, and reports a failed lookup instead of the old price", async () => {
  let ok = true;
  const fetched = mock.method(globalThis, "fetch", async () =>
    ok ? Response.json({ price: "90000.5" }) : new Response("", { status: 503 }),
  );
  const start = Date.now();
  assert.deepEqual(await Promise.all([fetchLiveSpotUsd(start), fetchLiveSpotUsd(start + 59_000)]), [90000.5, 90000.5]);
  assert.equal(fetched.mock.callCount(), 1);

  ok = false;
  await assert.rejects(fetchLiveSpotUsd(start + 61_000), /503/);
  ok = true;
  assert.equal(await fetchLiveSpotUsd(start + 62_000), 90000.5);
});
