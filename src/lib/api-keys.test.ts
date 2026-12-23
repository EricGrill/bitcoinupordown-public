import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { findKey, keyFromHeaders, newApiKey } from "./api-keys.ts";
import { apiStorePath, loadApiData, updateApiData } from "./api-store.ts";

describe("API keys", () => {
  it("stores only the hash and finds the key again", async () => {
    const dir = await mkdtemp(join(tmpdir(), "btc-api-"));
    try {
      const { key, record } = newApiKey("my bot", new Date());
      assert.match(key, /^bud_[0-9a-f]{48}$/);
      await updateApiData(dir, (data) => {
        data.keys.push(record);
      });
      const raw = await readFile(apiStorePath(dir), "utf8");
      assert.ok(!raw.includes(key), "the plain key is never written");
      const data = await loadApiData(dir);
      assert.equal(findKey(data, key)?.id, record.id);
      assert.equal(findKey(data, "bud_wrong"), null);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("serializes concurrent writers", async () => {
    const dir = await mkdtemp(join(tmpdir(), "btc-api-"));
    try {
      await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          updateApiData(dir, (data) => {
            data.keys.push(newApiKey(`k${i}`, new Date()).record);
          }),
        ),
      );
      assert.equal((await loadApiData(dir)).keys.length, 20);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("reads Bearer and X-API-Key headers", () => {
    assert.equal(keyFromHeaders(new Headers({ authorization: "Bearer bud_abc" })), "bud_abc");
    assert.equal(keyFromHeaders(new Headers({ "x-api-key": " bud_def " })), "bud_def");
    assert.equal(keyFromHeaders(new Headers({ authorization: "Basic xyz" })), null);
  });
});
