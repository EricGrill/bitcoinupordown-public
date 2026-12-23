import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  inspectOtsDigestProof,
  inspectOtsProof,
  stampDigestWithOpenTimestamps,
  stampWithOpenTimestamps,
  verifyOtsBindsFile,
} from "./ots.ts";

describe("OpenTimestamps binding", () => {
  it("binds a proof to the file digest and rejects a one-character edit", async () => {
    const original = Buffer.from('{"call":"up"}\n', "utf8");
    const proof = await stampWithOpenTimestamps(original);
    const info = inspectOtsProof(proof, original);
    assert.equal(info.bound, true);
    assert.equal(info.fileDigest, createHash("sha256").update(original).digest("hex"));
    assert.equal(info.pending || info.bitcoinAttested, true);
    assert.equal(verifyOtsBindsFile(original, proof), true);

    const tampered = Buffer.from('{"call":"dn"}\n', "utf8");
    assert.equal(verifyOtsBindsFile(tampered, proof), false);

    const dir = await mkdtemp(join(tmpdir(), "ots-"));
    try {
      const filePath = join(dir, "calls.json");
      const proofPath = `${filePath}.ots`;
      await writeFile(filePath, original);
      await writeFile(proofPath, proof);
      const cli = spawnSync(
        process.execPath,
        [join(process.cwd(), "node_modules/opentimestamps/ots-cli.js"), "info", proofPath],
        { encoding: "utf8" },
      );
      assert.equal(cli.status, 0, cli.stderr || cli.stdout);
      assert.match(cli.stdout, /File sha256 hash:/);
      assert.match(cli.stdout, new RegExp(info.fileDigest));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("stamps a 32-byte hex digest directly for NIP-03 Nostr event proofs", async () => {
    const digestHex = createHash("sha256").update("nostr-event-preimage").digest("hex");
    const proof = await stampDigestWithOpenTimestamps(digestHex);
    const info = inspectOtsDigestProof(proof, digestHex);
    assert.equal(info.bound, true);
    assert.equal(info.fileDigest, digestHex);
    assert.equal(info.pending || info.bitcoinAttested, true);

    const otherDigest = createHash("sha256").update("different-event").digest("hex");
    assert.equal(inspectOtsDigestProof(proof, otherDigest).bound, false);
  });
});
