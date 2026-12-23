import {
  FADE_ID,
  MOMENTUM_ID,
  entrantIdFromStored,
  prepareInput,
  runAlgorithms,
  type HorizonProbabilities,
  type OptionsSurface,
  type PriceSample,
} from "./algorithms.ts";
import type { DailyClose } from "./backtest.ts";
import { nineAmDaysBefore } from "./clock.ts";
import { percentChange } from "./direction.ts";
import { HORIZONS, type HorizonId } from "./horizons.ts";
import { probabilityUpFromChange } from "./predict.ts";
import type { PriceRecord } from "./price-quotes.ts";
import { PUBLIC_SOURCE, type PublicSource } from "./public-source.ts";
import { SETTLEMENT_RULE } from "./settlement-price.ts";
import type { StoredPrediction } from "./store.ts";
import { historyFromCloses } from "./walk-forward.ts";

export type PublishedEntrant = {
  id: string;
  probabilities: Partial<HorizonProbabilities>;
  /** False when rerunning the code on these inputs did not give the published odds. */
  reproducible: boolean;
};

/** Everything the algorithms saw at 9:00 AM. The daily calls file commits to this file's hash. */
export type CallInputsFile = {
  kind: "inputs";
  date: string;
  asOf: string;
  /** True when the file was rebuilt after its calls file was already written, so no hash covers it. */
  recovered: boolean;
  prices: { start: PriceRecord } & Record<HorizonId, PriceRecord>;
  /** Coinbase daily UTC closes, one per day starting at `from`. Null marks a day without one. */
  closes: { source: "coinbase"; from: string | null; values: Array<number | null> };
  options: OptionsSurface | null;
  settlementRule: typeof SETTLEMENT_RULE;
  source: PublicSource;
  entrants: PublishedEntrant[];
};

const DAY_MS = 24 * 60 * 60 * 1000;
/** Machine-learning odds can differ in the last few digits between computers. */
export const PROBABILITY_TOLERANCE = 1e-6;

function utcDay(at: number): string {
  return new Date(at).toISOString().slice(0, 10);
}

export function packCloses(history: PriceSample[]): CallInputsFile["closes"] {
  if (history.length === 0) return { source: "coinbase", from: null, values: [] };
  const byDate = new Map(history.map((point) => [utcDay(point.at), point.price]));
  const dates = [...byDate.keys()].sort();
  const values: Array<number | null> = [];
  for (let at = Date.parse(dates[0]); at <= Date.parse(dates[dates.length - 1]); at += DAY_MS) {
    values.push(byDate.get(utcDay(at)) ?? null);
  }
  return { source: "coinbase", from: dates[0], values };
}

export function unpackCloses(closes: CallInputsFile["closes"]): DailyClose[] {
  if (!closes.from) return [];
  const start = Date.parse(closes.from);
  return closes.values.flatMap((close, i) => (close == null ? [] : [{ date: utcDay(start + i * DAY_MS), close }]));
}

/** Rerun every algorithm from a published inputs file, the same way the daily job runs them. */
export function recomputeEntrants(
  inputs: Pick<CallInputsFile, "date" | "asOf" | "prices" | "closes" | "options">,
): Record<string, HorizonProbabilities> {
  const asOf = new Date(inputs.asOf);
  const startPrice = inputs.prices.start.price;
  const history = historyFromCloses(unpackCloses(inputs.closes), inputs.date);
  history.push({ at: asOf.getTime(), price: startPrice });
  const house = {} as HorizonProbabilities;
  const fade = {} as HorizonProbabilities;
  for (const horizon of HORIZONS) {
    const prior = inputs.prices[horizon.id].price;
    history.push({ at: nineAmDaysBefore(asOf, horizon.days).getTime(), price: prior });
    house[horizon.id] = probabilityUpFromChange(percentChange(prior, startPrice));
    fade[horizon.id] = 1 - house[horizon.id];
  }
  const forecasts = runAlgorithms(prepareInput({ asOf, startPrice, history, options: inputs.options }));
  return {
    ...Object.fromEntries(forecasts.map((row) => [row.id, row.probabilities])),
    [MOMENTUM_ID]: house,
    [FADE_ID]: fade,
  };
}

export function buildCallInputs(input: {
  date: string;
  asOf: Date;
  recovered?: boolean;
  priceOf: (at: Date) => PriceRecord | undefined;
  history: PriceSample[];
  options: OptionsSurface | null;
  rows: StoredPrediction[];
}): CallInputsFile {
  const priceOf = (at: Date): PriceRecord => {
    const record = input.priceOf(at);
    if (!record) throw new Error(`no saved exchange prices for ${at.toISOString()}`);
    return record;
  };
  const prices = { start: priceOf(input.asOf) } as CallInputsFile["prices"];
  for (const horizon of HORIZONS) prices[horizon.id] = priceOf(nineAmDaysBefore(input.asOf, horizon.days));

  const base = {
    kind: "inputs" as const,
    date: input.date,
    asOf: input.asOf.toISOString(),
    recovered: input.recovered ?? false,
    prices,
    closes: packCloses(input.history),
    options: input.options && input.options.asOf <= input.asOf.getTime() ? input.options : null,
    settlementRule: SETTLEMENT_RULE,
    source: PUBLIC_SOURCE,
  };

  const published = new Map<string, Partial<HorizonProbabilities>>();
  for (const row of input.rows) {
    const id = entrantIdFromStored(row.algorithm);
    published.set(id, { ...published.get(id), [row.horizon]: row.probabilityUp });
  }
  const rerun = recomputeEntrants(base);
  return {
    ...base,
    entrants: [...published].map(([id, probabilities]) => ({
      id,
      probabilities,
      reproducible: matches(probabilities, rerun[id]),
    })),
  };
}

export function matches(published: Partial<HorizonProbabilities>, rerun: HorizonProbabilities | undefined): boolean {
  if (!rerun) return false;
  return (Object.entries(published) as Array<[HorizonId, number]>).every(
    ([horizon, value]) => Math.abs(value - rerun[horizon]) <= PROBABILITY_TOLERANCE,
  );
}
