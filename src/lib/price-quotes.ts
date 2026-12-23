import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  fetchExchangePriceAt,
  fetchMedianPriceAt,
  priceRuleFor,
  type ExchangeQuote,
  type PriceRule,
  type SettlementExchange,
} from "./settlement-price.ts";

/** One price we scored with, and every exchange price behind it. */
export type PriceRecord = {
  at: string;
  rule: PriceRule;
  price: number;
  quotes: ExchangeQuote[];
  missing: SettlementExchange[];
};

export type PriceBook = Record<string, PriceRecord>;

const bookPath = (dataDir: string) => join(dataDir, "price-quotes.json");
const key = (rule: PriceRule, at: Date) => `${rule}:${at.toISOString()}`;

export async function loadPriceBook(dataDir: string): Promise<PriceBook> {
  try {
    return JSON.parse(await readFile(bookPath(dataDir), "utf8")) as PriceBook;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}

export function priceFromBook(book: PriceBook, at: Date, callDate: string): PriceRecord | undefined {
  return book[key(priceRuleFor(callDate), at)];
}

async function fetchRecord(at: Date, rule: PriceRule): Promise<PriceRecord> {
  if (rule === "coinbase") {
    const price = await fetchExchangePriceAt("coinbase", at);
    return { at: at.toISOString(), rule, price, quotes: [{ exchange: "coinbase", price }], missing: [] };
  }
  return { at: at.toISOString(), rule, ...(await fetchMedianPriceAt(at)) };
}

/** The scored price at an instant. Saved on first use, so a repeated run gives the same result. */
export async function scoredPriceAt(
  dataDir: string,
  at: Date,
  callDate: string,
  fetcher: typeof fetchRecord = fetchRecord,
): Promise<number> {
  const book = await loadPriceBook(dataDir);
  const known = priceFromBook(book, at, callDate);
  if (known) return known.price;
  const rule = priceRuleFor(callDate);
  const record = await fetcher(at, rule);
  book[key(rule, at)] = record;
  await mkdir(dataDir, { recursive: true });
  const temp = `${bookPath(dataDir)}.${randomUUID()}.tmp`;
  await writeFile(temp, `${JSON.stringify(book)}\n`);
  await rename(temp, bookPath(dataDir));
  return record.price;
}
