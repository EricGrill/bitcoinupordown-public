import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Call, Direction } from "./direction.ts";
import { isHorizonId, type HorizonId } from "./horizons.ts";
import { probabilityUpFromChange } from "./predict.ts";

export type CallSource = "live" | "backtest";

export type StoredPrediction = {
  id: string;
  predicted: Call;
  algorithm: string;
  startPrice: number;
  startedAt: string;
  /** When the call was recorded; later than startedAt if the 9 AM run was late. */
  madeAt?: string;
  endsAt: string;
  change24hPct: number;
  endPrice?: number;
  actual?: Direction;
  hit?: boolean;
  settledAt?: string;
  horizon: HorizonId;
  probabilityUp: number;
  source: CallSource;
  callDate: string;
};

export type StoreData = {
  predictions: StoredPrediction[];
};

type LegacyPrediction = {
  id: string;
  predicted: Call;
  algorithm: string;
  startPrice: number;
  startedAt: string;
  madeAt?: string;
  endsAt: string;
  change24hPct: number;
  endPrice?: number;
  actual?: Direction;
  hit?: boolean;
  settledAt?: string;
  horizon?: HorizonId;
  probabilityUp?: number;
  source?: CallSource;
  callDate?: string;
};

export function storePath(dataDir: string): string {
  return join(dataDir, "predictions.json");
}

export function storeDbPath(dataDir: string): string {
  return join(dataDir, "predictions.sqlite");
}

function callDateFrom(row: LegacyPrediction): string {
  if (row.callDate) return row.callDate;
  if (/^\d{4}-\d{2}-\d{2}/.test(row.id)) return row.id.slice(0, 10);
  return row.startedAt.slice(0, 10);
}

function normalize(row: LegacyPrediction): StoredPrediction {
  const horizon = row.horizon && isHorizonId(row.horizon) ? row.horizon : "1d";
  return {
    id: row.id,
    predicted: row.predicted,
    algorithm: row.algorithm,
    startPrice: row.startPrice,
    startedAt: row.startedAt,
    madeAt: row.madeAt,
    endsAt: row.endsAt,
    change24hPct: row.change24hPct,
    endPrice: row.endPrice,
    actual: row.actual,
    hit: row.hit,
    settledAt: row.settledAt,
    horizon,
    probabilityUp: row.probabilityUp ?? probabilityUpFromChange(row.change24hPct),
    source: row.source === "backtest" ? "backtest" : "live",
    callDate: callDateFrom(row),
  };
}

function openDb(dataDir: string): DatabaseSync {
  const db = new DatabaseSync(storeDbPath(dataDir));
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS predictions (
      id TEXT PRIMARY KEY,
      callDate TEXT NOT NULL,
      horizon TEXT NOT NULL,
      source TEXT NOT NULL,
      predicted TEXT NOT NULL,
      probabilityUp REAL NOT NULL,
      algorithm TEXT NOT NULL,
      startPrice REAL NOT NULL,
      startedAt TEXT NOT NULL,
      madeAt TEXT,
      endsAt TEXT NOT NULL,
      change24hPct REAL NOT NULL,
      endPrice REAL,
      actual TEXT,
      hit INTEGER,
      settledAt TEXT
    );
    DROP INDEX IF EXISTS predictions_live_slot;
    CREATE UNIQUE INDEX IF NOT EXISTS predictions_live_algo_slot
      ON predictions(callDate, horizon, algorithm) WHERE source = 'live';
  `);
  return db;
}

function readAll(db: DatabaseSync): StoredPrediction[] {
  const rows = db.prepare("SELECT * FROM predictions ORDER BY startedAt ASC, horizon ASC").all() as Array<
    Record<string, unknown>
  >;
  return rows.map((row) =>
    normalize({
      id: String(row.id),
      predicted: row.predicted as Call,
      algorithm: String(row.algorithm),
      startPrice: Number(row.startPrice),
      startedAt: String(row.startedAt),
      madeAt: row.madeAt == null ? undefined : String(row.madeAt),
      endsAt: String(row.endsAt),
      change24hPct: Number(row.change24hPct),
      endPrice: row.endPrice == null ? undefined : Number(row.endPrice),
      actual: row.actual == null ? undefined : (row.actual as Direction),
      hit: row.hit == null ? undefined : Boolean(row.hit),
      settledAt: row.settledAt == null ? undefined : String(row.settledAt),
      horizon: row.horizon as HorizonId,
      probabilityUp: Number(row.probabilityUp),
      source: row.source as CallSource,
      callDate: String(row.callDate),
    }),
  );
}

async function readLegacyJson(dataDir: string): Promise<StoredPrediction[]> {
  try {
    const raw = await readFile(storePath(dataDir), "utf8");
    const parsed = JSON.parse(raw) as { predictions?: LegacyPrediction[] };
    return Array.isArray(parsed.predictions) ? parsed.predictions.map(normalize) : [];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

function writeAll(db: DatabaseSync, predictions: StoredPrediction[]): void {
  db.exec("BEGIN");
  try {
    db.exec("DELETE FROM predictions");
    const insert = db.prepare(`
      INSERT INTO predictions (
        id, callDate, horizon, source, predicted, probabilityUp, algorithm,
        startPrice, startedAt, madeAt, endsAt, change24hPct, endPrice, actual, hit, settledAt
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const row of predictions) {
      insert.run(
        row.id,
        row.callDate,
        row.horizon,
        row.source,
        row.predicted,
        row.probabilityUp,
        row.algorithm,
        row.startPrice,
        row.startedAt,
        row.madeAt ?? null,
        row.endsAt,
        row.change24hPct,
        row.endPrice ?? null,
        row.actual ?? null,
        row.hit == null ? null : row.hit ? 1 : 0,
        row.settledAt ?? null,
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export async function loadStore(dataDir: string): Promise<StoreData> {
  await mkdir(dataDir, { recursive: true });
  const db = openDb(dataDir);
  try {
    const existing = readAll(db);
    if (existing.length > 0) return { predictions: existing };
    const legacy = await readLegacyJson(dataDir);
    if (legacy.length > 0) writeAll(db, legacy);
    return { predictions: legacy };
  } finally {
    db.close();
  }
}

export async function saveStore(dataDir: string, data: StoreData): Promise<void> {
  await mkdir(dataDir, { recursive: true });
  const db = openDb(dataDir);
  try {
    writeAll(
      db,
      data.predictions.map((row) => normalize(row)),
    );
  } finally {
    db.close();
  }
}

export function defaultDataDir(): string {
  return process.env.DATA_DIR || join(process.cwd(), "data");
}
