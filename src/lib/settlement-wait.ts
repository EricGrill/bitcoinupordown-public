import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  SETTLEMENT_EXCHANGES,
  priceRuleFor,
  type ExchangeQuote,
  type SettlementExchange,
} from "./settlement-price.ts";

export const QUORUM_RETRY_MS = 5 * 60_000;
export const QUORUM_STALL_AFTER_MS = 6 * 60 * 60_000;

export type SettlementWait = {
  status: "waiting_quorum";
  rule: "median";
  at: string;
  waitingSince: string;
  lastAttemptAt: string;
  nextRetryAt: string;
  quotes: ExchangeQuote[];
  missing: SettlementExchange[];
};

export type SettlementWaitBook = Record<string, SettlementWait>;

const waitPath = (dataDir: string) => join(dataDir, "settlement-waits.json");

export function settlementWaitKey(callDate: string, at: Date): string {
  return `${priceRuleFor(callDate)}:${at.toISOString()}`;
}

export function settlementWaitFor(waits: SettlementWaitBook, callDate: string, at: Date): SettlementWait | undefined {
  return waits[settlementWaitKey(callDate, at)];
}

export async function loadSettlementWaits(dataDir: string): Promise<SettlementWaitBook> {
  try {
    return JSON.parse(await readFile(waitPath(dataDir), "utf8")) as SettlementWaitBook;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}

export async function saveSettlementWaits(dataDir: string, waits: SettlementWaitBook): Promise<void> {
  await mkdir(dataDir, { recursive: true });
  const temp = `${waitPath(dataDir)}.${randomUUID()}.tmp`;
  await writeFile(temp, `${JSON.stringify(waits)}\n`);
  await rename(temp, waitPath(dataDir));
}

export function recordSettlementWait(
  waits: SettlementWaitBook,
  callDate: string,
  at: Date,
  quotes: ExchangeQuote[],
  missing: SettlementExchange[],
  now: Date,
): SettlementWait {
  const key = settlementWaitKey(callDate, at);
  const previous = waits[key];
  const wait: SettlementWait = {
    status: "waiting_quorum",
    rule: "median",
    at: at.toISOString(),
    waitingSince: previous?.waitingSince ?? now.toISOString(),
    lastAttemptAt: now.toISOString(),
    nextRetryAt: new Date(now.getTime() + QUORUM_RETRY_MS).toISOString(),
    quotes,
    missing,
  };
  waits[key] = wait;
  return wait;
}

export function clearSettlementWait(waits: SettlementWaitBook, callDate: string, at: Date): void {
  delete waits[settlementWaitKey(callDate, at)];
}

export function settlementRetryDue(wait: SettlementWait, now: Date): boolean {
  return Date.parse(wait.nextRetryAt) <= now.getTime();
}

export function nextSettlementRetryIn(waits: SettlementWaitBook, now: Date): number | undefined {
  const delays = Object.values(waits).map((wait) => Math.max(1_000, Date.parse(wait.nextRetryAt) - now.getTime()));
  return delays.length ? Math.min(...delays) : undefined;
}

export function isSettlementStalled(wait: SettlementWait, now: Date): boolean {
  return now.getTime() - Date.parse(wait.waitingSince) >= QUORUM_STALL_AFTER_MS;
}

export function settlementHealth(waits: SettlementWaitBook, now: Date) {
  const waiting = Object.values(waits).sort((a, b) => a.waitingSince.localeCompare(b.waitingSince));
  const stalled = waiting.some((wait) => isSettlementStalled(wait, now));
  return {
    ok: !stalled,
    status: stalled ? "stalled" : waiting.length ? "waiting_quorum" : "ok",
    retryEverySeconds: QUORUM_RETRY_MS / 1000,
    stallAfterHours: QUORUM_STALL_AFTER_MS / 3_600_000,
    waiting,
  };
}

export function withSettlementWait<T extends { callDate: string; endsAt: string }>(
  prediction: T,
  waits: SettlementWaitBook,
): T & Partial<SettlementWait> {
  const wait = settlementWaitFor(waits, prediction.callDate, new Date(prediction.endsAt));
  return wait ? { ...prediction, ...wait } : { ...prediction };
}

function exchangeLabel(exchange: SettlementExchange): string {
  return `${exchange.slice(0, 1).toUpperCase()}${exchange.slice(1)}`;
}

export function waitingForPricesText(wait: SettlementWait): string {
  const answered = wait.quotes.map((quote) => exchangeLabel(quote.exchange));
  const missing = wait.missing.map(exchangeLabel);
  return (
    `Waiting for prices: ${wait.quotes.length} of ${SETTLEMENT_EXCHANGES.length} exchanges answered ` +
    `(${answered.length ? answered.join(", ") : "none"}). ` +
    `Missing: ${missing.length ? missing.join(", ") : "none"}. Retrying every 5 min.`
  );
}
