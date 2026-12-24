import { priceAtOrBefore, type PricePoint } from "./windows.ts";

export const SETTLEMENT_EXCHANGES = ["coinbase", "bitstamp", "bitfinex", "kraken", "gemini"] as const;
export type SettlementExchange = (typeof SETTLEMENT_EXCHANGES)[number];

export const MIN_SETTLEMENT_EXCHANGES = 3;

/** Calls made on or after this day use the median. Earlier calls keep the Coinbase price they were made under. */
export const MEDIAN_RULE_START = "2026-12-23";

export type PriceRule = "median" | "coinbase";

export function priceRuleFor(callDate: string): PriceRule {
  return callDate >= MEDIAN_RULE_START ? "median" : "coinbase";
}

export const SETTLEMENT_RULE = {
  method: "median",
  from: MEDIAN_RULE_START,
  exchanges: [...SETTLEMENT_EXCHANGES],
  minimumExchanges: MIN_SETTLEMENT_EXCHANGES,
  price: "Each exchange's last BTC-USD price at or before the minute, no more than 15 minutes old.",
  missingExchange:
    "Drop any exchange without such a price. If fewer than three remain, wait and retry. One exchange never decides.",
  retry: "Retry every 5 minutes for the same 9:00 AM target minute.",
  deadline:
    "After 6 hours, publish the stall and turn /api/health/settlement red. Keep retrying every 5 minutes. Never fall back silently to one exchange.",
  evenCount: "With an even number of exchanges, use the average of the two middle prices.",
  earlierCalls: "Calls made before the start date are scored with the Coinbase price, as announced when they were made.",
} as const;

export type ExchangeQuote = {
  exchange: SettlementExchange;
  price: number;
};

export class SettlementPriceError extends Error {
  readonly quotes: ExchangeQuote[];
  readonly missing: SettlementExchange[];

  constructor(message: string, quotes: ExchangeQuote[], missing: SettlementExchange[]) {
    super(message);
    this.name = "SettlementPriceError";
    this.quotes = quotes;
    this.missing = missing;
  }
}

const MINUTE = 60_000;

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
    throw new Error(`${url} returned ${response.status}`);
  }
  return response.json();
}

function candlePoints(rows: Array<{ startMs: number; close: number }>, granularityMs: number, t: number): PricePoint[] {
  const oldest = t - 15 * MINUTE;
  return rows
    .map((row) => ({ t: row.startMs + granularityMs, price: row.close }))
    .filter((point) => point.t >= oldest && Number.isFinite(point.t) && Number.isFinite(point.price) && point.price > 0)
    .sort((a, b) => a.t - b.t);
}

async function coinbasePriceAt(t: number): Promise<number> {
  const start = encodeURIComponent(new Date(t - 15 * MINUTE).toISOString());
  const end = encodeURIComponent(new Date(t).toISOString());
  const candles = (await readJson(
    `https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=60&start=${start}&end=${end}`,
  )) as number[][];
  const point = priceAtOrBefore(
    candlePoints(
      candles.map((candle) => ({ startMs: candle[0] * 1000, close: candle[4] })),
      MINUTE,
      t,
    ),
    t,
  );
  if (!point) throw new Error("Coinbase has no Bitcoin price at that minute");
  return point.price;
}

async function bitfinexPriceAt(t: number): Promise<number> {
  const start = t - 15 * MINUTE;
  // Bitfinex candles are [mts, open, close, high, low, volume], newest first.
  const candles = (await readJson(
    `https://api-pub.bitfinex.com/v2/candles/trade:1m:tBTCUSD/hist?start=${start}&end=${t}&limit=20`,
  )) as number[][];
  const point = priceAtOrBefore(
    candlePoints(
      candles.map((candle) => ({ startMs: candle[0], close: candle[2] })),
      MINUTE,
      t,
    ),
    t,
  );
  if (!point) throw new Error("Bitfinex has no Bitcoin price at that minute");
  return point.price;
}

async function bitstampPriceAt(t: number): Promise<number> {
  const start = Math.floor((t - 15 * MINUTE) / 1000);
  const end = Math.floor(t / 1000);
  const raw = (await readJson(
    `https://www.bitstamp.net/api/v2/ohlc/btcusd/?step=60&limit=20&start=${start}&end=${end}`,
  )) as { data?: { ohlc?: Array<{ timestamp: string; close: string }> } };
  const rows = raw.data?.ohlc ?? [];
  const point = priceAtOrBefore(
    candlePoints(
      rows.map((row) => ({ startMs: Number(row.timestamp) * 1000, close: Number(row.close) })),
      MINUTE,
      t,
    ),
    t,
  );
  if (!point) throw new Error("Bitstamp has no Bitcoin price at that minute");
  return point.price;
}

async function geminiPriceAt(t: number): Promise<number> {
  const candles = (await readJson("https://api.gemini.com/v2/candles/btcusd/1m")) as number[][];
  const point = priceAtOrBefore(
    candlePoints(
      candles.map((candle) => ({ startMs: candle[0], close: candle[4] })),
      MINUTE,
      t,
    ),
    t,
  );
  if (!point) throw new Error("Gemini has no Bitcoin price at that minute");
  return point.price;
}

type KrakenTrades = { error?: string[]; result?: Record<string, unknown> & { last?: string } };

/** Kraken only keeps recent candles, but its trades go back years. */
async function krakenPriceAt(t: number): Promise<number> {
  for (const minutes of [2, 15]) {
    let since = String((t - minutes * MINUTE) * 1_000_000);
    let found: number | null = null;
    for (let page = 0; page < 5; page += 1) {
      const raw = (await readJson(
        `https://api.kraken.com/0/public/Trades?pair=XBTUSD&since=${since}&count=1000`,
      )) as KrakenTrades;
      if (raw.error?.length) throw new Error(`Kraken: ${raw.error.join(", ")}`);
      const trades = (Object.entries(raw.result ?? {}).find(([key]) => key !== "last")?.[1] ?? []) as Array<
        [string, string, number]
      >;
      const before = trades.filter((trade) => trade[2] * 1000 <= t);
      if (before.length > 0) found = Number(before[before.length - 1][0]);
      if (before.length < trades.length || trades.length < 1000 || !raw.result?.last) {
        if (found != null) return found;
        break;
      }
      since = raw.result.last;
    }
  }
  throw new Error("Kraken has no Bitcoin price at that minute");
}

const FETCHERS: Record<SettlementExchange, (t: number) => Promise<number>> = {
  coinbase: coinbasePriceAt,
  bitstamp: bitstampPriceAt,
  bitfinex: bitfinexPriceAt,
  kraken: krakenPriceAt,
  gemini: geminiPriceAt,
};

export function fetchExchangePriceAt(exchange: SettlementExchange, at: Date): Promise<number> {
  return FETCHERS[exchange](at.getTime());
}

export function medianPrice(prices: number[]): number {
  if (prices.length === 0) throw new Error("median of an empty price list");
  const sorted = [...prices].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

export async function fetchExchangeQuotes(at: Date): Promise<{
  quotes: ExchangeQuote[];
  missing: SettlementExchange[];
}> {
  const t = at.getTime();
  const quotes: ExchangeQuote[] = [];
  const missing: SettlementExchange[] = [];
  await Promise.all(
    SETTLEMENT_EXCHANGES.map(async (exchange) => {
      try {
        const price = await FETCHERS[exchange](t);
        if (!Number.isFinite(price) || price <= 0) throw new Error("invalid price");
        quotes.push({ exchange, price });
      } catch {
        missing.push(exchange);
      }
    }),
  );
  quotes.sort((a, b) => a.exchange.localeCompare(b.exchange));
  missing.sort();
  return { quotes, missing };
}

/** Median of at least three exchange prices. A missing exchange is dropped; one exchange never decides. */
export async function fetchMedianPriceAt(at: Date): Promise<{
  price: number;
  quotes: ExchangeQuote[];
  missing: SettlementExchange[];
}> {
  const { quotes, missing } = await fetchExchangeQuotes(at);
  if (quotes.length < MIN_SETTLEMENT_EXCHANGES) {
    throw new SettlementPriceError(
      `Need at least ${MIN_SETTLEMENT_EXCHANGES} exchange prices at ${at.toISOString()}; got ${quotes.length}` +
        (missing.length ? ` (missing ${missing.join(", ")})` : ""),
      quotes,
      missing,
    );
  }
  return { price: medianPrice(quotes.map((quote) => quote.price)), quotes, missing };
}
