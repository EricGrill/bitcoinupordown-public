import { WINDOWS, priceAtOrBefore, type PricePoint } from "./windows.ts";

const COINBASE_TICKER = "https://api.exchange.coinbase.com/products/BTC-USD/ticker";
const COINBASE_CANDLES = "https://api.exchange.coinbase.com/products/BTC-USD/candles";
const COINGECKO_CHART =
  "https://api.coingecko.com/api/v3/coins/bitcoin/market_chart?vs_currency=usd&days=365";
const COINGECKO_SPOT =
  "https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd";

export type MarketQuote = {
  priceUsd: number;
  points: PricePoint[];
  fetchedAt: string;
};

type Cache = { expires: number; quote: MarketQuote };
let cache: Cache | null = null;
let lastGood: MarketQuote | null = null;

async function readJson(url: string): Promise<unknown> {
  const response = await fetch(url, {
    headers: {
      accept: "application/json",
      "user-agent": "bitcoinupordown.com",
    },
    signal: AbortSignal.timeout(10_000),
    cache: "no-store",
  });
  if (!response.ok) {
    throw new Error(`Price source returned ${response.status}`);
  }
  return response.json();
}

const MINUTE = 60_000;

/** Coinbase stamps a candle with its start, but the close price belongs to its end. */
export function candlesToPoints(candles: number[][], granularityMs: number): PricePoint[] {
  return candles
    .map((candle) => ({ t: candle[0] * 1000 + granularityMs, price: candle[4] }))
    .filter((point) => Number.isFinite(point.t) && Number.isFinite(point.price))
    .sort((a, b) => a.t - b.t);
}

async function coinbasePriceAt(t: number): Promise<number> {
  const start = encodeURIComponent(new Date(t - 15 * MINUTE).toISOString());
  const end = encodeURIComponent(new Date(t).toISOString());
  const candles = await readJson(`${COINBASE_CANDLES}?granularity=60&start=${start}&end=${end}`);
  const point = priceAtOrBefore(candlesToPoints(candles as number[][], MINUTE), t);
  if (!point) throw new Error(`Coinbase has no Bitcoin price at ${new Date(t).toISOString()}`);
  return point.price;
}

export type DailyClose = { date: string; close: number };

function utcDate(seconds: number): string {
  return new Date(seconds * 1000).toISOString().slice(0, 10);
}

/** Coinbase daily UTC closes, paged 300 days at a time. */
export async function fetchCoinbaseDailyCloses(startDate: string, endDate: string): Promise<DailyClose[]> {
  const startMs = Date.parse(`${startDate}T00:00:00.000Z`);
  const endMs = Date.parse(`${endDate}T00:00:00.000Z`);
  const dayMs = 24 * 60 * 60 * 1000;
  const byDate = new Map<string, number>();
  for (let cursor = startMs; cursor <= endMs; cursor += 300 * dayMs) {
    const chunkEnd = Math.min(endMs, cursor + 299 * dayMs);
    const start = encodeURIComponent(new Date(cursor).toISOString());
    const end = encodeURIComponent(new Date(chunkEnd + dayMs).toISOString());
    const candles = (await readJson(`${COINBASE_CANDLES}?granularity=86400&start=${start}&end=${end}`)) as number[][];
    for (const candle of candles) {
      const date = utcDate(candle[0]);
      if (date >= startDate && date <= endDate && Number.isFinite(candle[4])) {
        byDate.set(date, candle[4]);
      }
    }
  }
  return [...byDate.entries()]
    .map(([date, close]) => ({ date, close }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

async function fetchCoinbaseQuote(now: number): Promise<MarketQuote> {
  const [tickerRaw, ...starts] = await Promise.all([
    readJson(COINBASE_TICKER),
    ...WINDOWS.map(async (window) => ({ t: now - window.ms, price: await coinbasePriceAt(now - window.ms) })),
  ]);
  const priceUsd = Number((tickerRaw as { price?: string }).price);
  if (!Number.isFinite(priceUsd)) {
    throw new Error("Coinbase omitted Bitcoin USD data");
  }
  return {
    priceUsd,
    points: [...starts, { t: now, price: priceUsd }].sort((a, b) => a.t - b.t),
    fetchedAt: new Date(now).toISOString(),
  };
}

async function fetchCoinGeckoQuote(now: number): Promise<MarketQuote> {
  const [chartRaw, spotRaw] = await Promise.all([readJson(COINGECKO_CHART), readJson(COINGECKO_SPOT)]);
  const chart = chartRaw as { prices?: [number, number][] };
  const spot = spotRaw as { bitcoin?: { usd?: number } };
  const points = (chart.prices ?? []).map(([t, price]) => ({ t, price }));
  const priceUsd = spot.bitcoin?.usd ?? points.at(-1)?.price;
  if (priceUsd == null) {
    throw new Error("Price source omitted Bitcoin USD data");
  }
  points.push({ t: now, price: priceUsd });
  return {
    priceUsd,
    points,
    fetchedAt: new Date(now).toISOString(),
  };
}

async function fetchFreshQuote(now: number): Promise<MarketQuote> {
  try {
    return await fetchCoinbaseQuote(now);
  } catch (coinbaseError) {
    try {
      return await fetchCoinGeckoQuote(now);
    } catch {
      throw coinbaseError;
    }
  }
}

export async function fetchMarketQuote(now = Date.now()): Promise<MarketQuote> {
  if (cache && cache.expires > now) return cache.quote;

  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const quote = await fetchFreshQuote(now);
      cache = { expires: now + 5 * 60_000, quote };
      lastGood = quote;
      return quote;
    } catch (error) {
      lastError = error;
      if (attempt < 2) {
        await new Promise((resolve) => setTimeout(resolve, attempt === 0 ? 1000 : 2000));
      }
    }
  }

  if (lastGood) return lastGood;
  throw lastError instanceof Error ? lastError : new Error("Price lookup failed");
}

let liveSpot: { expires: number; price: Promise<number> } | null = null;

/**
 * Live Coinbase spot price, shared for up to a minute so page views do not each call Coinbase.
 * Unlike fetchMarketQuote, a failed lookup never returns a stale last-good price.
 */
export function fetchLiveSpotUsd(now = Date.now()): Promise<number> {
  if (liveSpot && liveSpot.expires > now) return liveSpot.price;
  const entry = {
    expires: now + MINUTE,
    price: readJson(COINBASE_TICKER).then((raw) => {
      const price = Number((raw as { price?: string }).price);
      if (!Number.isFinite(price) || price <= 0) throw new Error("Coinbase omitted Bitcoin USD data");
      return price;
    }),
  };
  liveSpot = entry;
  entry.price.catch(() => {
    if (liveSpot === entry) liveSpot = null;
  });
  return entry.price;
}
