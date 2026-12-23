import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { currentPredictionWindow } from "./clock.ts";
import { HORIZONS } from "./horizons.ts";
import { inspectOtsProof, stampWithOpenTimestamps, upgradeOpenTimestamps, verifyOtsBindsFile } from "./ots.ts";
import { houseLiveCalls } from "./house.ts";
import type { CallInputsFile } from "./call-inputs.ts";
import { loadPriceBook, priceFromBook, type PriceBook } from "./price-quotes.ts";
import { PUBLIC_SOURCE, type PublicSource } from "./public-source.ts";
import { SETTLEMENT_RULE, type ExchangeQuote, type PriceRule } from "./settlement-price.ts";
import { loadStore, type StoredPrediction } from "./store.ts";

export type StampStatus = "not_yet_anchored" | "pending" | "anchored";

export type StampRecord = {
  status: StampStatus;
  error?: string;
  updatedAt: string;
};

export type StampIndex = {
  calls: Record<string, StampRecord>;
  settlements: Record<string, StampRecord>;
};

export type Stamper = {
  stamp(fileBytes: Buffer): Promise<Buffer>;
  upgrade(proofBytes: Buffer): Promise<{ changed: boolean; bytes: Buffer }>;
  inspect(proofBytes: Buffer, fileBytes: Buffer): { bound: boolean; bitcoinAttested: boolean };
};

export type ChainCheck = { ok: true } | { ok: false; reason: string };

const DATE_ID = /^\d{4}-\d{2}-\d{2}$/;

export const defaultStamper: Stamper = {
  stamp: (fileBytes) => stampWithOpenTimestamps(fileBytes),
  upgrade: (proofBytes) => upgradeOpenTimestamps(proofBytes),
  inspect: (proofBytes, fileBytes) => {
    const info = inspectOtsProof(proofBytes, fileBytes);
    return { bound: info.bound, bitcoinAttested: info.bitcoinAttested };
  },
};

export function sha256Hex(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function canonicalJson(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

export function attestRoot(dataDir: string): string {
  return join(dataDir, "attest");
}

export function callsFilePath(dataDir: string, date: string): string {
  return join(attestRoot(dataDir), "calls", `${date}.json`);
}

export function settlementFilePath(dataDir: string, date: string): string {
  return join(attestRoot(dataDir), "settlements", `${date}.json`);
}

export function inputsFilePath(dataDir: string, date: string): string {
  return join(attestRoot(dataDir), "inputs", `${date}.json`);
}

export function proofPath(filePath: string): string {
  return `${filePath}.ots`;
}

export function stampIndexPath(dataDir: string): string {
  return join(attestRoot(dataDir), "stamps.json");
}

export function stampStatusLabel(status: StampStatus | undefined): string {
  if (status === "anchored") return "anchored in Bitcoin";
  return "not yet anchored";
}

export function isDateId(value: string): boolean {
  return DATE_ID.test(value);
}

async function writeAtomic(path: string, bytes: Buffer | string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.${randomUUID()}.tmp`;
  await writeFile(temp, bytes);
  await rename(temp, path);
}

async function readIfPresent(path: string): Promise<Buffer | null> {
  try {
    return await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function loadStampIndex(dataDir: string): Promise<StampIndex> {
  const raw = await readIfPresent(stampIndexPath(dataDir));
  if (!raw) return { calls: {}, settlements: {} };
  const parsed = JSON.parse(raw.toString("utf8")) as StampIndex;
  return {
    calls: parsed.calls ?? {},
    settlements: parsed.settlements ?? {},
  };
}

async function saveStampIndex(dataDir: string, index: StampIndex): Promise<void> {
  await writeAtomic(stampIndexPath(dataDir), `${JSON.stringify(index, null, 2)}\n`);
}

function byHorizon(a: StoredPrediction, b: StoredPrediction): number {
  const order = (row: StoredPrediction) => HORIZONS.findIndex((horizon) => horizon.id === row.horizon);
  return order(a) - order(b) || a.callDate.localeCompare(b.callDate);
}

export type CallsAttestEntry = {
  horizon: string;
  call: "up" | "down";
  probabilityUp: number;
  price: number;
  algorithm: string;
  time: string;
  endsAt: string;
};

export type CallsAttestFile = {
  kind: "calls";
  date: string;
  previousHash: string | null;
  calls: CallsAttestEntry[];
  /** From 2026-12-23: the public code, the scoring rule, and the SHA-256 of the inputs file. */
  source?: PublicSource;
  settlementRule?: typeof SETTLEMENT_RULE;
  inputsHash?: string;
};

export type SettlementAttestEntry = {
  callDate: string;
  horizon: string;
  call: "up" | "down";
  probabilityUp: number;
  actual: "up" | "down" | "flat" | undefined;
  hit: boolean | undefined;
  startPrice: number;
  endPrice: number | undefined;
  algorithm: string;
  settledAt: string | undefined;
  priceRule?: PriceRule;
  endQuotes?: ExchangeQuote[];
};

export type SettlementAttestFile = {
  kind: "settlement";
  date: string;
  previousHash: string | null;
  settlements: SettlementAttestEntry[];
};

function callsPayload(
  date: string,
  previousHash: string | null,
  rows: StoredPrediction[],
  inputs: Buffer | null,
): CallsAttestFile {
  return {
    kind: "calls",
    date,
    previousHash,
    calls: rows.map((row) => ({
      horizon: row.horizon,
      call: row.predicted,
      probabilityUp: row.probabilityUp,
      price: row.startPrice,
      algorithm: row.algorithm,
      time: row.startedAt,
      endsAt: row.endsAt,
    })),
    ...(inputs ? { source: PUBLIC_SOURCE, settlementRule: SETTLEMENT_RULE, inputsHash: sha256Hex(inputs) } : {}),
  };
}

function settlementPayload(
  date: string,
  previousHash: string | null,
  rows: StoredPrediction[],
  book: PriceBook,
): SettlementAttestFile {
  const endPrices = (row: StoredPrediction) => {
    const record = priceFromBook(book, new Date(row.endsAt), row.callDate);
    return record && record.price === row.endPrice ? { priceRule: record.rule, endQuotes: record.quotes } : {};
  };
  return {
    kind: "settlement",
    date,
    previousHash,
    settlements: rows.map((row) => ({
      callDate: row.callDate,
      horizon: row.horizon,
      call: row.predicted,
      probabilityUp: row.probabilityUp,
      actual: row.actual,
      hit: row.hit,
      startPrice: row.startPrice,
      endPrice: row.endPrice,
      algorithm: row.algorithm,
      settledAt: row.settledAt,
      ...endPrices(row),
    })),
  };
}

/** The 9:00 AM Eastern day a call settles on. */
export function settlementDate(row: StoredPrediction): string {
  return currentPredictionWindow(new Date(row.endsAt)).id;
}

function groupByDate(rows: StoredPrediction[], dateOf: (row: StoredPrediction) => string): Array<[string, StoredPrediction[]]> {
  const groups = new Map<string, StoredPrediction[]>();
  for (const row of rows) groups.set(dateOf(row), [...(groups.get(dateOf(row)) ?? []), row]);
  return [...groups].sort(([x], [y]) => x.localeCompare(y)).map(([date, group]) => [date, group.sort(byHorizon)]);
}

async function listDatedFiles(dir: string): Promise<string[]> {
  try {
    const names = await readdir(dir);
    return names
      .filter((name) => name.endsWith(".json") && isDateId(name.slice(0, -5)))
      .map((name) => name.slice(0, -5))
      .sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

async function verifyChain(
  dataDir: string,
  kind: "calls" | "settlements",
  pathFor: (dataDir: string, date: string) => string,
): Promise<ChainCheck> {
  const dates = await listDatedFiles(join(attestRoot(dataDir), kind));
  let previousBytes: Buffer | null = null;
  for (const date of dates) {
    const bytes = await readFile(pathFor(dataDir, date));
    let parsed: { date?: string; previousHash?: string | null };
    try {
      parsed = JSON.parse(bytes.toString("utf8")) as { date?: string; previousHash?: string | null };
    } catch {
      return { ok: false, reason: `${kind} file ${date} is not valid JSON` };
    }
    if (parsed.date !== date) return { ok: false, reason: `${kind} file ${date} has the wrong date` };
    const expected = previousBytes == null ? null : sha256Hex(previousBytes);
    if (parsed.previousHash !== expected) {
      return { ok: false, reason: `${kind} file ${date} does not match the previous day's hash` };
    }
    previousBytes = bytes;
  }
  return { ok: true };
}

export function verifyCallsChain(dataDir: string): Promise<ChainCheck> {
  return verifyChain(dataDir, "calls", callsFilePath);
}

export function verifySettlementsChain(dataDir: string): Promise<ChainCheck> {
  return verifyChain(dataDir, "settlements", settlementFilePath);
}

export function verifyProofBindsFile(fileBytes: Buffer, proofBytes: Buffer, stamper: Stamper = defaultStamper): boolean {
  try {
    return stamper.inspect(proofBytes, fileBytes).bound;
  } catch {
    return verifyOtsBindsFile(fileBytes, proofBytes);
  }
}

async function previousHashFor(
  dataDir: string,
  date: string,
  pathFor: (dataDir: string, date: string) => string,
  kind: "calls" | "settlements",
): Promise<string | null> {
  const dates = (await listDatedFiles(join(attestRoot(dataDir), kind))).filter((id) => id < date);
  const previous = dates.at(-1);
  if (!previous) return null;
  return sha256Hex(await readFile(pathFor(dataDir, previous)));
}

async function ensureCanonicalFile(
  path: string,
  payload: unknown,
): Promise<Buffer> {
  const existing = await readIfPresent(path);
  if (existing) return existing;
  const bytes = Buffer.from(canonicalJson(payload), "utf8");
  await writeAtomic(path, bytes);
  return bytes;
}

async function stampOne(input: {
  filePath: string;
  fileBytes: Buffer;
  stamper: Stamper;
  now: Date;
  current?: StampRecord;
}): Promise<StampRecord> {
  const otsPath = proofPath(input.filePath);
  const existingProof = await readIfPresent(otsPath);

  if (!existingProof) {
    try {
      const proof = await input.stamper.stamp(input.fileBytes);
      if (!input.stamper.inspect(proof, input.fileBytes).bound) {
        throw new Error("stamp proof is not bound to the file");
      }
      await writeAtomic(otsPath, proof);
      const bitcoinAttested = input.stamper.inspect(proof, input.fileBytes).bitcoinAttested;
      return {
        status: bitcoinAttested ? "anchored" : "pending",
        updatedAt: input.now.toISOString(),
      };
    } catch (error) {
      return {
        status: "not_yet_anchored",
        error: error instanceof Error ? error.message : "stamp failed",
        updatedAt: input.now.toISOString(),
      };
    }
  }

  if (!input.stamper.inspect(existingProof, input.fileBytes).bound) {
    return {
      status: "not_yet_anchored",
      error: "stored proof does not match the file",
      updatedAt: input.now.toISOString(),
    };
  }

  if (input.stamper.inspect(existingProof, input.fileBytes).bitcoinAttested) {
    return { status: "anchored", updatedAt: input.current?.updatedAt ?? input.now.toISOString() };
  }

  try {
    const upgraded = await input.stamper.upgrade(existingProof);
    if (upgraded.changed) await writeAtomic(otsPath, upgraded.bytes);
    const info = input.stamper.inspect(upgraded.bytes, input.fileBytes);
    return {
      status: info.bitcoinAttested ? "anchored" : "pending",
      updatedAt: input.now.toISOString(),
    };
  } catch (error) {
    return {
      status: "pending",
      error: error instanceof Error ? error.message : "upgrade failed",
      updatedAt: input.now.toISOString(),
    };
  }
}

export async function listAttestDates(dataDir: string, kind: "calls" | "settlements"): Promise<string[]> {
  return listDatedFiles(join(attestRoot(dataDir), kind));
}

/** Write canonical daily calls and settlement files without talking to any network service. */
export async function ensureDailyAttestFiles(input: {
  dataDir: string;
  now: Date;
}): Promise<{ calls: string[]; settlements: string[] }> {
  const store = await loadStore(input.dataDir);
  const live = houseLiveCalls(store.predictions);
  const book = await loadPriceBook(input.dataDir);
  const calls: string[] = [];
  const settlements: string[] = [];

  // A file never changes once written, so only write it when its day is complete.
  for (const [date, rows] of groupByDate(live, (row) => row.callDate)) {
    if (rows.length < HORIZONS.length) continue;
    const path = callsFilePath(input.dataDir, date);
    const previousHash = await previousHashFor(input.dataDir, date, callsFilePath, "calls");
    await ensureCanonicalFile(path, callsPayload(date, previousHash, rows, await readIfPresent(inputsFilePath(input.dataDir, date))));
    calls.push(date);
  }

  for (const [date, rows] of groupByDate(live, settlementDate)) {
    if (Date.parse(rows[0].endsAt) > input.now.getTime()) break;
    // Later files chain to this one, so stop here until every call due that day is scored.
    if (rows.some((row) => !row.settledAt)) break;
    const path = settlementFilePath(input.dataDir, date);
    const previousHash = await previousHashFor(input.dataDir, date, settlementFilePath, "settlements");
    await ensureCanonicalFile(path, settlementPayload(date, previousHash, rows, book));
    settlements.push(date);
  }

  return { calls, settlements };
}

export async function attestDailyRecords(input: {
  dataDir: string;
  now: Date;
  stamper?: Stamper;
}): Promise<StampIndex> {
  const stamper = input.stamper ?? defaultStamper;
  const ready = await ensureDailyAttestFiles({ dataDir: input.dataDir, now: input.now });
  const index = await loadStampIndex(input.dataDir);

  const stampDay = async (kind: "calls" | "settlements", date: string) => {
    if (index[kind][date]?.status === "anchored") return;
    const path = kind === "calls" ? callsFilePath(input.dataDir, date) : settlementFilePath(input.dataDir, date);
    const bytes = await readIfPresent(path);
    if (!bytes) return;
    index[kind][date] = await stampOne({
      filePath: path,
      fileBytes: bytes,
      stamper,
      now: input.now,
      current: index[kind][date],
    });
  };

  for (const date of ready.calls) {
    await stampDay("calls", date);
  }

  for (const date of ready.settlements) {
    await stampDay("settlements", date);
  }

  await saveStampIndex(input.dataDir, index);
  return index;
}

const FAILED_STAMP_RETRY_MS = 60_000;
const PENDING_STAMP_RETRY_MS = 10 * 60_000;

/** How soon to try again: quickly after a failed stamp, slowly while waiting for a Bitcoin block. */
export function retryStampsIn(index: StampIndex): number | null {
  const statuses = [...Object.values(index.calls), ...Object.values(index.settlements)].map((record) => record.status);
  if (statuses.includes("not_yet_anchored")) return FAILED_STAMP_RETRY_MS;
  if (statuses.includes("pending")) return PENDING_STAMP_RETRY_MS;
  return null;
}

/** Save what the algorithms saw. Frozen as soon as the day's calls file, which names its hash, is written. */
export async function saveCallInputs(dataDir: string, inputs: CallInputsFile): Promise<boolean> {
  if (await readIfPresent(callsFilePath(dataDir, inputs.date))) return false;
  await writeAtomic(inputsFilePath(dataDir, inputs.date), canonicalJson(inputs));
  return true;
}

export async function readAttestBytes(path: string): Promise<Buffer | null> {
  return readIfPresent(path);
}
