import assert from "node:assert/strict";
import { it } from "node:test";
import source from "../../public-source.json" with { type: "json" };
import { sourceDigest } from "../../scripts/source-digest.ts";

it("names a public commit that matches the algorithm code in this repo", async () => {
  assert.equal(
    source.digest,
    await sourceDigest(),
    "Code that decides our calls changed since it was last made public. Run scripts/publish-public.sh, then commit public-source.json.",
  );
});
