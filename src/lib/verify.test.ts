import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { attestDailyRecords, callsFilePath, inputsFilePath, saveCallInputs, settlementFilePath } from "./attest.ts";
import { buildCallInputs } from "./call-inputs.ts";
import { runDailyJob } from "./daily-job.ts";
import { loadPriceBook, priceFromBook, scoredPriceAt } from "./price-quotes.ts";
import { medianPrice, priceRuleFor, type ExchangeQuote } from "./settlement-price.ts";
import { verifyDay, type FileKind, type VerifyOptions, type VerifyResult, type VerifySource } from "./verify-core.ts";
import { historyFromCloses } from "./walk-forward.ts";

const DAY = "2026-12-23";
const NEXT = "2026-12-24";
const secret = generateSecretKey();
const pubkey = getPublicKey(secret);

const sha = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest();
const MAGIC = Buffer.from("004f70656e54696d657374616d7073000050726f6f6600bf89e2e884e89294", "hex");

/** A real, minimal proof: the file's hash is itself the Merkle root of block 100. */
function proofFor(bytes: Uint8Array): Buffer {
  return Buffer.concat([MAGIC, Buffer.from([1, 8]), sha(bytes), Buffer.from("000588960d73d719010164", "hex")]);
}

function signed(bytes: Uint8Array, key = secret) {
  return finalizeEvent(
    { kind: 1, created_at: 1_798_000_000, tags: [["x", sha(bytes).toString("hex")]], content: "calls" },
    key,
  );
}

const exchangePrice = async (exchange: string, at: Date): Promise<number> => {
  const base = 45000 + Math.round(Math.sin(at.getTime() / 9e8) * 3000);
  return base + { coinbase: 0, bitstamp: 4, bitfinex: 70, kraken: 2, gemini: -9 }[exchange]!;
};

async function fakeRecord(at: Date) {
  const quotes: ExchangeQuote[] = [];
  for (const exchange of ["bitstamp", "coinbase", "kraken"] as const) {
    quotes.push({ exchange, price: await exchangePrice(exchange, at) });
  }
  return {
    at: at.toISOString(),
    rule: "median" as const,
    price: medianPrice(quotes.map((quote) => quote.price)),
    quotes,
    missing: [],
  };
}

type Files = Record<string, Buffer>;
let dir: string;
let honest: Files;

/** `edit` changes one file. Everything around it is then re-stamped and re-signed, as a cheating site would. */
function sourceOf(files: Files, overrides: Partial<VerifySource> = {}): VerifySource {
  const days = (kind: FileKind) =>
    Object.keys(files).filter((key) => key.startsWith(`${kind}/`)).map((key) => key.split("/")[1]);
  const log = (kind: FileKind) => Object.fromEntries(days(kind).map((day) => [day, { event: signed(files[`${kind}/${day}`]) }]));
  return {
    dates: async () => ({ calls: days("calls"), settlements: days("settlements") }),
    file: async (kind, date) => files[`${kind}/${date}`] ?? null,
    proof: async (kind, date) => (files[`${kind}/${date}`] ? proofFor(files[`${kind}/${date}`]) : null),
    nostr: async () => ({ calls: log("calls"), settlements: log("settlements") }),
    ...overrides,
  };
}

function options(files: Files, more: VerifyOptions = {}): VerifyOptions {
  return {
    now: new Date("2026-12-24T14:05:00Z"),
    pubkey,
    // Block 100 holds whichever file is asked about: the test proof leads straight from file to root.
    blockHeader: async () => ({ merkleRoot: "", time: 1_798_037_000, sources: ["test"] }),
    ...more,
  };
}

async function check(files: Files, overrides: Partial<VerifySource> = {}, more: VerifyOptions = {}): Promise<VerifyResult> {
  // Each proof names its own root, so give the verifier the root of the file being checked.
  const roots = new Set(Object.values(files).map((bytes) => Buffer.from(sha(bytes)).reverse().toString("hex")));
  let current = "";
  const source = sourceOf(files, overrides);
  const tracked: VerifySource = {
    ...source,
    proof: async (kind, date) => {
      const bytes = await source.proof(kind, date);
      if (bytes) current = Buffer.from(bytes.slice(MAGIC.length + 2, MAGIC.length + 34)).reverse().toString("hex");
      return bytes;
    },
  };
  return verifyDay(tracked, DAY, {
    ...options(files),
    blockHeader: async () => ({ merkleRoot: roots.has(current) ? current : "00", time: 1_798_037_000, sources: ["test"] }),
    ...more,
  });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests reach into files on purpose
type Loose = any;

function edit(files: Files, key: string, change: (value: Loose) => void): Files {
  const value = JSON.parse(files[key].toString("utf8"));
  change(value);
  return { ...files, [key]: Buffer.from(`${JSON.stringify(value)}\n`) };
}

function failures(result: VerifyResult): string {
  return result.checks.filter((row) => row.status === "fail").map((row) => `${row.check}: ${row.detail}`).join("\n");
}

describe("verifyDay", () => {
  before(async () => {
    dir = await mkdtemp(join(tmpdir(), "btc-verify-"));
    const closes = Array.from({ length: 900 }, (_, i) => ({
      date: new Date(Date.parse("2026-12-24") - (900 - i) * 86_400_000).toISOString().slice(0, 10),
      close: 45000 + Math.round(Math.sin(i / 11) * 5000 + (i % 7) * 90),
    }));
    for (const day of [DAY, NEXT]) {
      const now = new Date(`${day}T14:00:05Z`);
      const history = historyFromCloses(closes, day);
      const optionsSurface = { asOf: Date.parse(`${day}T00:00:00Z`), impliedVolPct: 51.3, source: "deribit-dvol" };
      await runDailyJob({
        now,
        dataDir: dir,
        priceAt: (at, callDate) => scoredPriceAt(dir, at, callDate, fakeRecord),
        history,
        options: optionsSurface,
        beforeSave: async (data) => {
          const book = await loadPriceBook(dir);
          const priceOf = (at: Date) => priceFromBook(book, at, data.date);
          await saveCallInputs(dir, buildCallInputs({ ...data, priceOf, history, options: optionsSurface }));
        },
      });
      const stamper = {
        stamp: async (bytes: Buffer) => proofFor(bytes),
        upgrade: async (bytes: Buffer) => ({ changed: false, bytes }),
        inspect: () => ({ bound: true, bitcoinAttested: true }),
      };
      await attestDailyRecords({ dataDir: dir, now, stamper });
    }
    honest = {
      [`calls/${DAY}`]: await readFile(callsFilePath(dir, DAY)),
      [`calls/${NEXT}`]: await readFile(callsFilePath(dir, NEXT)),
      [`settlements/${NEXT}`]: await readFile(settlementFilePath(dir, NEXT)),
      [`inputs/${DAY}`]: await readFile(inputsFilePath(dir, DAY)),
    };
  });
  after(() => rm(dir, { recursive: true, force: true }));

  it("passes a day written by the real daily job, with every algorithm rerun", async () => {
    const result = await check(honest, {}, { exchangePrice });
    assert.equal(failures(result), "");
    const passed = result.checks.filter((row) => row.status === "pass").map((row) => row.detail).join("\n");
    assert.match(passed, /7 algorithms give the odds they published/);
    assert.match(passed, /the 1d call is a (hit|miss)/);
    assert.match(passed, /published prices match what the exchanges say now/);
    assert.match(result.checks.find((row) => row.status === "wait")!.detail, /7d, 30d, 365d/);
  });

  it("names a changed call, price, odds, or model output", async () => {
    const calls = `calls/${DAY}`;
    const flipped = edit(honest, calls, (file) => (file.calls[0].call = file.calls[0].call === "up" ? "down" : "up"));
    assert.match(failures(await check(flipped)), /recomputed-call: the 1d call is/);
    const priced = edit(honest, calls, (file) => (file.calls[1].price += 1));
    assert.match(failures(await check(priced)), /price: the 7d call starts at/);
    const odds = edit(honest, calls, (file) => (file.calls[2].probabilityUp += 0.01));
    assert.match(failures(await check(odds)), /the 30d odds are/);

    // Even with the hash in the calls file rewritten to match, changed inputs are caught.
    const rehash = (files: Files) =>
      edit(files, calls, (file) => (file.inputsHash = sha(files[`inputs/${DAY}`]).toString("hex")));
    const model = rehash(edit(honest, `inputs/${DAY}`, (file) => (file.entrants.find((row: Loose) => row.id === "logit-returns@1").probabilities["7d"] += 0.01)));
    assert.match(failures(await check(model)), /logit-returns@1 gives different odds/);
    const quote = rehash(edit(honest, `inputs/${DAY}`, (file) => (file.prices.start.quotes[2].price = 1)));
    assert.match(failures(await check(quote)), /the 9:00 AM price is .* but the median/);
    const lone = rehash(edit(honest, `inputs/${DAY}`, (file) => file.prices.start.quotes.splice(1)));
    assert.match(failures(await check(lone)), /uses only 1 exchanges/);
  });

  it("catches prices that agree with each other but not with the exchanges", async () => {
    const lying = async (exchange: string, at: Date) => (await exchangePrice(exchange, at)) * (exchange === "kraken" ? 1.01 : 1);
    assert.match(failures(await check(honest, {}, { exchangePrice: lying })), /exchange-prices: .*kraken now says/);
  });

  it("names a changed score, and a result that scores a different call", async () => {
    const key = `settlements/${NEXT}`;
    const hit = edit(honest, key, (file) => (file.settlements[0].hit = !file.settlements[0].hit));
    assert.match(failures(await check(hit)), /recomputed-score: the 1d result says/);
    const end = edit(honest, key, (file) => (file.settlements[0].endPrice += 500));
    assert.match(failures(await check(end)), /the 1d end price is .* but the median/);
    const other = edit(honest, key, (file) => (file.settlements[0].call = file.settlements[0].call === "up" ? "down" : "up"));
    assert.match(failures(await check(other)), /scores a different call than the one we published/);
    const missing = Object.fromEntries(Object.entries(honest).filter(([name]) => name !== key));
    assert.match(failures(await check(missing, {}, { now: new Date("2026-12-24T16:00:00Z") })), /1d result was due 2026-12-24 and is missing/);
  });

  it("names changed inputs, a broken chain, a wrong signature and a wrong Bitcoin proof", async () => {
    const inputs = edit(honest, `inputs/${DAY}`, (file) => (file.options.impliedVolPct = 99));
    assert.match(failures(await check(inputs)), /inputs: the input prices .* changed after/);

    const early = { ...honest, "calls/2026-12-22": Buffer.from('{"date":"2026-12-22"}\n') };
    assert.match(failures(await check(early)), /hash-chain: calls file 2026-12-23 does not match the hash of 2026-12-22/);

    const other = generateSecretKey();
    const nostr = async () => ({ calls: { [DAY]: { event: signed(honest[`calls/${DAY}`], other) } } });
    assert.match(failures(await check(honest, { nostr })), /nostr-signature: .* different key/);
    const forged = async () => ({ calls: { [DAY]: { event: { ...signed(honest[`calls/${DAY}`]), content: "changed" } } } });
    assert.match(failures(await check(honest, { nostr: forged })), /the signature .* is not valid/);

    const proof = async () => proofFor(Buffer.from("another file"));
    assert.match(failures(await check(honest, { proof })), /bitcoin-proof: the Bitcoin proof is for a different file/);
    const blockHeader = async () => ({ merkleRoot: "ab".repeat(32), time: 1, sources: ["test"] });
    assert.match(failures(await check(honest, {}, { blockHeader })), /does not lead to block 100/);
  });

  it("scores calls from before the median rule on Coinbase alone", () => {
    assert.equal(priceRuleFor("2026-12-22"), "coinbase");
    assert.equal(priceRuleFor("2026-12-23"), "median");
  });

  it("freezes the inputs once the calls file names their hash", async () => {
    const inputs = JSON.parse(honest[`inputs/${DAY}`].toString("utf8"));
    assert.equal(await saveCallInputs(dir, { ...inputs, options: null }), false);
    assert.deepEqual(await readFile(inputsFilePath(dir, DAY)), honest[`inputs/${DAY}`]);
  });
});
