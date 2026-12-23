import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BACKTEST_START } from "./backtest.ts";
import { directionFromPrices, percentChange, type Direction } from "./direction.ts";
import { fetchCoinbaseDailyCloses, fetchLiveSpotUsd } from "./prices.ts";
import { defaultDataDir } from "./store.ts";

export const SINCE_DATA_START = BACKTEST_START;
export const LAST_HALVING = "2024-04-20";
export const DAILY_CLOSES_FILE = "daily-closes.json";

export const PRICE_SOURCE_NOTE =
  "Price then is the Coinbase BTC-USD daily UTC close, not the price at the moment someone bought. Price now is the live Coinbase BTC-USD spot price.";

export type SinceStore = {
  get(date: string): Promise<number | null>;
  set(date: string, close: number): Promise<void>;
  all(): Promise<Record<string, number>>;
};

export type SinceDeps = {
  now: () => Date;
  store: SinceStore;
  fetchDailyClose: (date: string) => Promise<number>;
  fetchLivePrice: () => Promise<number>;
};

export type SinceOk = {
  ok: true;
  date: string;
  thenPrice: number;
  nowPrice: number;
  changePct: number;
  direction: Direction;
  sourceNote: string;
};

export type SinceErr = {
  ok: false;
  code: "invalid" | "future" | "too-early" | "feed-failure";
  message: string;
};

export type SinceResult = SinceOk | SinceErr;

export type QuickPicks = {
  halving: string;
  yearAgo: string;
  ath: string | null;
};

export function parseSinceDate(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day));
  if (utc.toISOString().slice(0, 10) !== value) return null;
  return value;
}

export function utcDate(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function addUtcYears(date: string, years: number): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year + years, month - 1, day)).toISOString().slice(0, 10);
}

export function quickPickDates(now: Date, closes: Record<string, number>): QuickPicks {
  const today = utcDate(now);
  let ath: string | null = null;
  let athClose = -Infinity;
  for (const [date, close] of Object.entries(closes)) {
    if (date > today) continue;
    if (close > athClose || (close === athClose && ath != null && date < ath)) {
      ath = date;
      athClose = close;
    }
  }
  return {
    halving: LAST_HALVING,
    yearAgo: addUtcYears(today, -1),
    ath,
  };
}

export function sinceMetadata(date: string): { title: string; description: string } {
  const parsed = parseSinceDate(date);
  if (!parsed) {
    return {
      title: "Up or down since…? · Bitcoin Up or Down",
      description: "Pick a date to see whether Bitcoin is up or down since that day's UTC close.",
    };
  }
  return {
    title: `Up or down since ${parsed} · Bitcoin Up or Down`,
    description: `See whether Bitcoin is up or down since the ${parsed} daily UTC close, with the price then and the price now.`,
  };
}

function fail(code: SinceErr["code"], message: string): SinceErr {
  return { ok: false, code, message };
}

export async function resolveSince(dateInput: string, deps: SinceDeps): Promise<SinceResult> {
  const date = parseSinceDate(dateInput);
  if (!date) {
    return fail("invalid", "Enter a valid date as YYYY-MM-DD.");
  }

  const today = utcDate(deps.now());
  if (date > today) {
    return fail("future", `${date} is in the future. Pick today or an earlier UTC date.`);
  }
  if (date < SINCE_DATA_START) {
    return fail("too-early", `Our daily closes start on ${SINCE_DATA_START}. Pick that date or later.`);
  }

  let thenPrice: number;
  try {
    if (date < today) {
      const cached = await deps.store.get(date);
      if (cached != null) {
        thenPrice = cached;
      } else {
        thenPrice = await deps.fetchDailyClose(date);
        await deps.store.set(date, thenPrice);
      }
    } else {
      thenPrice = await deps.fetchDailyClose(date);
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : "daily close lookup failed";
    return fail("feed-failure", `The price feed is unavailable, so the direction is unknown: ${detail}`);
  }

  let nowPrice: number;
  try {
    nowPrice = await deps.fetchLivePrice();
  } catch (error) {
    const detail = error instanceof Error ? error.message : "live price lookup failed";
    return fail("feed-failure", `The price feed is unavailable, so the direction is unknown: ${detail}`);
  }

  if (!Number.isFinite(thenPrice) || !Number.isFinite(nowPrice)) {
    return fail("feed-failure", "The price feed is unavailable, so the direction is unknown.");
  }

  const changePct = percentChange(thenPrice, nowPrice);
  return {
    ok: true,
    date,
    thenPrice,
    nowPrice,
    changePct,
    direction: directionFromPrices(thenPrice, nowPrice),
    sourceNote: PRICE_SOURCE_NOTE,
  };
}

type DiskCache = Record<string, number>;

async function readDiskCache(dataDir: string): Promise<DiskCache> {
  try {
    const raw = await readFile(join(dataDir, DAILY_CLOSES_FILE), "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const closes: DiskCache = {};
    for (const [date, close] of Object.entries(parsed as Record<string, unknown>)) {
      if (parseSinceDate(date) && typeof close === "number" && Number.isFinite(close)) {
        closes[date] = close;
      }
    }
    return closes;
  } catch {
    return {};
  }
}

async function writeDiskCache(dataDir: string, closes: DiskCache): Promise<void> {
  await mkdir(dataDir, { recursive: true });
  // Write then rename, so a page and its share card never read a half-written file.
  const target = join(dataDir, DAILY_CLOSES_FILE);
  const temporary = `${target}.${randomUUID()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(closes)}\n`, "utf8");
  await rename(temporary, target);
}

function diskStore(dataDir: string, cache: DiskCache): SinceStore {
  return {
    async get(date) {
      return cache[date] ?? null;
    },
    async set(date, close) {
      cache[date] = close;
      await writeDiskCache(dataDir, cache);
    },
    async all() {
      return { ...cache };
    },
  };
}

async function defaultFetchDailyClose(date: string): Promise<number> {
  const rows = await fetchCoinbaseDailyCloses(date, date);
  const row = rows.find((item) => item.date === date);
  if (!row) throw new Error(`Coinbase has no daily close for ${date}`);
  return row.close;
}

async function defaultFetchLivePrice(): Promise<number> {
  return fetchLiveSpotUsd();
}

async function defaultFetchCloseHistory(endDate: string): Promise<Array<{ date: string; close: number }>> {
  return fetchCoinbaseDailyCloses(SINCE_DATA_START, endDate);
}

function previousUtcDate(date: string): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day - 1)).toISOString().slice(0, 10);
}

export type LoadSinceOptions = {
  dataDir?: string;
  now?: () => Date;
  fetchDailyClose?: (date: string) => Promise<number>;
  fetchLivePrice?: () => Promise<number>;
  fetchCloseHistory?: (endDate: string) => Promise<Array<{ date: string; close: number }>>;
};

export type SincePageModel = {
  result: SinceResult | null;
  picks: QuickPicks;
  today: string;
};

export async function loadSincePage(dateInput: string | null, options: LoadSinceOptions = {}): Promise<SincePageModel> {
  const dataDir = options.dataDir ?? defaultDataDir();
  const now = options.now ?? (() => new Date());
  const today = utcDate(now());
  const cache = await readDiskCache(dataDir);
  const store = diskStore(dataDir, cache);
  const yesterday = previousUtcDate(today);

  const fetchCloseHistory = options.fetchCloseHistory ?? defaultFetchCloseHistory;
  if (yesterday >= SINCE_DATA_START && cache[yesterday] == null) {
    try {
      const history = await fetchCloseHistory(yesterday);
      for (const row of history) {
        if (row.date < today && Number.isFinite(row.close)) cache[row.date] = row.close;
      }
      await writeDiskCache(dataDir, cache);
    } catch {
      // Quick picks can still render; a missing close is handled when a date is resolved.
    }
  }

  const picks = quickPickDates(now(), cache);
  if (dateInput == null || dateInput === "") {
    return { result: null, picks, today };
  }

  const result = await resolveSince(dateInput, {
    now,
    store,
    fetchDailyClose: options.fetchDailyClose ?? defaultFetchDailyClose,
    fetchLivePrice: options.fetchLivePrice ?? (async () => {
      const price = await defaultFetchLivePrice();
      if (!Number.isFinite(price)) throw new Error("live price missing");
      return price;
    }),
  });

  return { result, picks, today };
}
