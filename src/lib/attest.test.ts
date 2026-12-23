import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  attestDailyRecords,
  callsFilePath,
  loadStampIndex,
  proofPath,
  settlementFilePath,
  stampStatusLabel,
  verifyCallsChain,
  verifyProofBindsFile,
  verifySettlementsChain,
  type Stamper,
} from "./attest.ts";
import { runDailyJob } from "./daily-job.ts";
import { loadStore } from "./store.ts";

const NINE_AM: Record<string, number> = {
  "2025-12-22T14:00:00.000Z": 90000,
  "2025-12-23T14:00:00.000Z": 90000,
  "2026-11-22T14:00:00.000Z": 60000,
  "2026-11-23T14:00:00.000Z": 60000,
  "2026-12-15T14:00:00.000Z": 46000,
  "2026-12-16T14:00:00.000Z": 46000,
  "2026-12-21T14:00:00.000Z": 44000,
  "2026-12-22T14:00:00.000Z": 45000,
  "2026-12-23T14:00:00.000Z": 44500,
};

async function priceAt(at: Date): Promise<number> {
  const price = NINE_AM[at.toISOString()];
  if (price == null) throw new Error(`asked for a price that is not at 9 AM: ${at.toISOString()}`);
  return price;
}

function sha256Hex(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function fakeProof(fileBytes: Buffer): Buffer {
  // Minimal stand-in: magic plus the file digest. Real OpenTimestamps proofs
  // are exercised separately; this lets retry/status tests stay offline.
  return Buffer.concat([Buffer.from("OTSFAKE"), createHash("sha256").update(fileBytes).digest()]);
}

function recordingStamper(options?: { failTimes?: number }): Stamper & { stamps: number; upgrades: number } {
  let remainingFails = options?.failTimes ?? 0;
  const stamper = {
    stamps: 0,
    upgrades: 0,
    async stamp(fileBytes: Buffer) {
      stamper.stamps += 1;
      if (remainingFails > 0) {
        remainingFails -= 1;
        throw new Error("calendar unavailable");
      }
      return fakeProof(fileBytes);
    },
    async upgrade(proofBytes: Buffer) {
      stamper.upgrades += 1;
      return { changed: false, bytes: proofBytes };
    },
    inspect(proofBytes: Buffer, fileBytes: Buffer) {
      const digest = createHash("sha256").update(fileBytes).digest();
      const bound = proofBytes.subarray(7).equals(digest);
      return { bound, bitcoinAttested: false };
    },
  };
  return stamper;
}

describe("daily attestation files", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "btc-attest-"));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  const run = (now: string) => runDailyJob({ now: new Date(now), dataDir: dir, priceAt });

  it("writes one canonical morning file with all four calls and their probabilities", async () => {
    await run("2026-12-22T14:00:00.000Z");
    const stamper = recordingStamper();
    await attestDailyRecords({ dataDir: dir, now: new Date("2026-12-22T14:00:00.000Z"), stamper });

    const raw = await readFile(callsFilePath(dir, "2026-12-22"), "utf8");
    const file = JSON.parse(raw) as {
      date: string;
      previousHash: string | null;
      calls: Array<Record<string, unknown>>;
    };
    assert.equal(file.date, "2026-12-22");
    assert.equal(file.previousHash, null);
    assert.deepEqual(file.calls.map((row) => row.horizon), ["1d", "7d", "30d", "365d"]);
    assert.deepEqual(file.calls.map((row) => row.algorithm), ["momentum-24h", "momentum-7d", "momentum-30d", "momentum-365d"]);
    assert.deepEqual(file.calls[0], {
      horizon: "1d",
      call: "up",
      probabilityUp: 0.5 + ((45000 - 44000) / 44000) * 100 / 20,
      price: 45000,
      algorithm: "momentum-24h",
      time: "2026-12-22T14:00:00.000Z",
      endsAt: "2026-12-23T14:00:00.000Z",
    });
    assert.equal(raw.endsWith("\n"), true);
    assert.equal(raw.includes("  "), false);
  });

  it("chains each morning file to the previous day's hash", async () => {
    await run("2026-12-22T14:00:00.000Z");
    const stamper = recordingStamper();
    await attestDailyRecords({ dataDir: dir, now: new Date("2026-12-22T14:00:00.000Z"), stamper });
    await run("2026-12-23T14:00:00.000Z");
    await attestDailyRecords({ dataDir: dir, now: new Date("2026-12-23T14:00:00.000Z"), stamper });

    const day1 = await readFile(callsFilePath(dir, "2026-12-22"));
    const day2 = JSON.parse(await readFile(callsFilePath(dir, "2026-12-23"), "utf8")) as {
      previousHash: string;
    };
    assert.equal(day2.previousHash, sha256Hex(day1));
    const chain = await verifyCallsChain(dir);
    assert.equal(chain.ok, true);
  });

  it("fails verification when one character in an old calls file is changed", async () => {
    await run("2026-12-22T14:00:00.000Z");
    const stamper = recordingStamper();
    await attestDailyRecords({ dataDir: dir, now: new Date("2026-12-22T14:00:00.000Z"), stamper });
    await run("2026-12-23T14:00:00.000Z");
    await attestDailyRecords({ dataDir: dir, now: new Date("2026-12-23T14:00:00.000Z"), stamper });

    const path = callsFilePath(dir, "2026-12-22");
    const original = await readFile(path, "utf8");
    await writeFile(path, original.replace('"up"', '"dn"'), "utf8");

    const chain = await verifyCallsChain(dir);
    assert.equal(chain.ok, false);
    const proof = await readFile(proofPath(path));
    assert.equal(verifyProofBindsFile(await readFile(path), proof, stamper), false);
  });

  it("writes a chained settlement file after a day is scored", async () => {
    await run("2026-12-22T14:00:00.000Z");
    const stamper = recordingStamper();
    await attestDailyRecords({ dataDir: dir, now: new Date("2026-12-22T14:00:00.000Z"), stamper });
    await run("2026-12-23T14:00:00.000Z");
    await attestDailyRecords({ dataDir: dir, now: new Date("2026-12-23T14:00:00.000Z"), stamper });

    const raw = await readFile(settlementFilePath(dir, "2026-12-23"), "utf8");
    const file = JSON.parse(raw) as {
      date: string;
      previousHash: string | null;
      settlements: Array<Record<string, unknown>>;
    };
    assert.equal(file.date, "2026-12-23");
    assert.equal(file.settlements.length, 1);
    assert.equal(file.settlements[0]?.callDate, "2026-12-22");
    assert.equal(file.settlements[0]?.horizon, "1d");
    assert.equal(file.previousHash, null);
    assert.equal(file.settlements[0]?.call, "up");
    assert.equal(file.settlements[0]?.actual, "down");
    assert.equal(file.settlements[0]?.hit, false);
    assert.equal(file.settlements[0]?.endPrice, 44500);
    const chain = await verifySettlementsChain(dir);
    assert.equal(chain.ok, true);
  });

  it("retries a failed stamp and reports the file as not yet anchored", async () => {
    await run("2026-12-22T14:00:00.000Z");
    const stamper = recordingStamper({ failTimes: 1 });
    await attestDailyRecords({ dataDir: dir, now: new Date("2026-12-22T14:00:00.000Z"), stamper });

    const first = await loadStampIndex(dir);
    assert.equal(first.calls["2026-12-22"]?.status, "not_yet_anchored");
    assert.equal(stampStatusLabel(first.calls["2026-12-22"]?.status), "not yet anchored");
    await assert.rejects(() => readFile(proofPath(callsFilePath(dir, "2026-12-22"))));

    await attestDailyRecords({ dataDir: dir, now: new Date("2026-12-22T15:00:00.000Z"), stamper });
    const second = await loadStampIndex(dir);
    assert.equal(second.calls["2026-12-22"]?.status, "pending");
    assert.equal(stamper.stamps, 2);
    const proof = await readFile(proofPath(callsFilePath(dir, "2026-12-22")));
    assert.equal(verifyProofBindsFile(await readFile(callsFilePath(dir, "2026-12-22")), proof, stamper), true);
  });

  it("does not rewrite a stamped morning file on a later run", async () => {
    await run("2026-12-22T14:00:00.000Z");
    const stamper = recordingStamper();
    await attestDailyRecords({ dataDir: dir, now: new Date("2026-12-22T14:00:00.000Z"), stamper });
    const before = await readFile(callsFilePath(dir, "2026-12-22"));
    await attestDailyRecords({ dataDir: dir, now: new Date("2026-12-22T18:00:00.000Z"), stamper });
    const after = await readFile(callsFilePath(dir, "2026-12-22"));
    assert.equal(sha256Hex(before), sha256Hex(after));
    const store = await loadStore(dir);
    assert.equal(store.predictions.filter((row) => row.algorithm.startsWith("momentum-")).length, 4);
  });
});
