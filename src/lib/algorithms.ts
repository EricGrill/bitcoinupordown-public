import { nineAmDaysBefore } from "./clock.ts";
import { percentChange } from "./direction.ts";
import { HORIZONS, type HorizonId } from "./horizons.ts";
import { predictNextDay, probabilityUpFromChange } from "./predict.ts";

export type PriceSample = {
  at: number;
  price: number;
};

export type OptionsSurface = {
  asOf: number;
  /** Implied volatility in percent, e.g. 55.2 for 55.2%. */
  impliedVolPct: number;
  source: string;
};

export type AlgorithmInput = {
  asOf: Date;
  startPrice: number;
  history: PriceSample[];
  options?: OptionsSurface | null;
};

export type HorizonProbabilities = Record<HorizonId, number>;

export type AlgorithmSpec = {
  id: string;
  version: number;
  name: string;
  description: string;
  optional?: boolean;
};

export const ALWAYS_UP_ID = "always-up@1";
export const MOMENTUM_ID = "momentum@1";
export const FADE_ID = "fade@1";
export const VOLATILITY_ID = "realized-vol@1";
export const ML_ID = "logit-returns@1";
export const BLEND_ID = "blend@1";
export const OPTIONS_ID = "options-implied@1";

export const HOUSE_ENTRANTS: AlgorithmSpec[] = [
  {
    id: ALWAYS_UP_ID,
    version: 1,
    name: "Always up",
    description: "Always publishes 100% up on every horizon. This is the baseline the others must beat.",
  },
  {
    id: MOMENTUM_ID,
    version: 1,
    name: "24-hour momentum",
    description:
      "The current rule: for each horizon, follow the move over the same lookback and map it to a probability.",
  },
  {
    id: FADE_ID,
    version: 1,
    name: "Fade the bot",
    description:
      "The opposite of the house momentum call on every horizon, with probability 1 minus the house probability. Live scores start at launch.",
  },
  {
    id: VOLATILITY_ID,
    version: 1,
    name: "Volatility model",
    description: "Scales the horizon momentum by recent realized volatility and turns the z-score into P(up).",
  },
  {
    id: ML_ID,
    version: 1,
    name: "Machine learning",
    description:
      "Walk-forward logistic regression on returns and realized volatility available at 9:00 AM. Deterministic: the same inputs always produce the same output.",
  },
  {
    id: BLEND_ID,
    version: 1,
    name: "Blend",
    description:
      "Unweighted average of always-up, momentum, volatility, machine learning, and options-implied odds when they published. Fade the bot is not included.",
  },
  {
    id: OPTIONS_ID,
    version: 1,
    name: "Options-implied odds",
    description: "Risk-neutral P(up) from Deribit Bitcoin implied volatility, using only quotes at or before 9:00 AM.",
    optional: true,
  },
];

export const CORE_ENTRANT_IDS = HOUSE_ENTRANTS.filter((row) => !row.optional).map((row) => row.id);

export function storedAlgorithmId(entrantId: string, horizon: HorizonId): string {
  if (entrantId === MOMENTUM_ID) {
    return horizon === "1d" ? "momentum-24h" : `momentum-${horizon}`;
  }
  return entrantId;
}

export function entrantIdFromStored(algorithm: string): string {
  if (algorithm === "momentum-24h" || /^momentum-(7d|30d|365d)$/.test(algorithm)) return MOMENTUM_ID;
  return algorithm;
}

export class LookaheadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LookaheadError";
  }
}

/** Algorithms may only see prices and option quotes stamped at or before 9:00 AM. */
export function assertNoLookahead(input: AlgorithmInput): void {
  const cutoff = input.asOf.getTime();
  for (const point of input.history) {
    if (point.at > cutoff) {
      throw new LookaheadError(
        `algorithm input includes data after 9:00 AM: ${new Date(point.at).toISOString()}`,
      );
    }
  }
  if (input.options && input.options.asOf > cutoff) {
    throw new LookaheadError(
      `algorithm input includes options data after 9:00 AM: ${new Date(input.options.asOf).toISOString()}`,
    );
  }
}

export function visibleHistory(history: PriceSample[], asOf: Date): PriceSample[] {
  const cutoff = asOf.getTime();
  return history
    .filter((point) => point.at <= cutoff && Number.isFinite(point.price) && point.price > 0)
    .sort((a, b) => a.at - b.at);
}

export function prepareInput(input: AlgorithmInput): AlgorithmInput {
  const prepared: AlgorithmInput = {
    asOf: input.asOf,
    startPrice: input.startPrice,
    history: visibleHistory(input.history, input.asOf),
    options:
      input.options && input.options.asOf <= input.asOf.getTime()
        ? input.options
        : input.options
          ? null
          : input.options,
  };
  if (input.options && input.options.asOf > input.asOf.getTime()) {
    prepared.options = null;
  }
  assertNoLookahead(prepared);
  return prepared;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clampProb(value: number): number {
  return clamp(value, 0.05, 0.95);
}

/** Abramowitz and Stegun 7.1.26 approximation of the normal CDF. */
export function normalCdf(x: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989422804014327 * Math.exp((-x * x) / 2);
  const p =
    d *
    t *
    (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x >= 0 ? 1 - p : p;
}

function priceAtOrBefore(history: PriceSample[], at: number): number | null {
  let found: number | null = null;
  for (const point of history) {
    if (point.at > at) break;
    found = point.price;
  }
  return found;
}

function dailyCloses(history: PriceSample[]): Array<{ date: string; close: number; at: number }> {
  const byDate = new Map<string, { date: string; close: number; at: number }>();
  for (const point of history) {
    const date = new Date(point.at).toISOString().slice(0, 10);
    byDate.set(date, { date, close: point.price, at: point.at });
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

function logReturns(closes: number[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < closes.length; i += 1) {
    if (closes[i - 1] > 0 && closes[i] > 0) out.push(Math.log(closes[i] / closes[i - 1]));
  }
  return out;
}

function realizedVol(closes: number[], window = 30): number | null {
  const returns = logReturns(closes.slice(-(window + 1)));
  if (returns.length < 5) return null;
  const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length;
  const variance = returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / returns.length;
  return Math.sqrt(variance);
}

function lookbackPrice(input: AlgorithmInput, days: number): number | null {
  const at = nineAmDaysBefore(input.asOf, days).getTime();
  return priceAtOrBefore(input.history, at);
}

function horizonChangePct(input: AlgorithmInput, days: number): number | null {
  const prior = lookbackPrice(input, days);
  if (prior == null) return null;
  return percentChange(prior, input.startPrice);
}

export function alwaysUpProbabilities(): HorizonProbabilities {
  return { "1d": 1, "7d": 1, "30d": 1, "365d": 1 };
}

export function momentumProbabilities(input: AlgorithmInput): HorizonProbabilities {
  const out = {} as HorizonProbabilities;
  for (const horizon of HORIZONS) {
    const change = horizonChangePct(input, horizon.days);
    out[horizon.id] = change == null ? 0.5 : probabilityUpFromChange(change);
  }
  return out;
}

/** Opposite of the house momentum call: P_fade(up) = 1 - P_momentum(up). */
export function fadeProbabilities(momentum: HorizonProbabilities): HorizonProbabilities {
  const out = {} as HorizonProbabilities;
  for (const horizon of HORIZONS) {
    out[horizon.id] = 1 - momentum[horizon.id];
  }
  return out;
}

export function volatilityProbabilities(input: AlgorithmInput): HorizonProbabilities {
  const closes = dailyCloses(input.history).map((row) => row.close);
  const dailyVol = realizedVol(closes, 30);
  const out = {} as HorizonProbabilities;
  for (const horizon of HORIZONS) {
    const prior = lookbackPrice(input, horizon.days);
    if (prior == null || dailyVol == null || dailyVol === 0) {
      out[horizon.id] = 0.5;
      continue;
    }
    const z = Math.log(input.startPrice / prior) / (dailyVol * Math.sqrt(horizon.days));
    out[horizon.id] = clampProb(normalCdf(z));
  }
  return out;
}

type Sample = { x: number[]; y: number };

function rollingVol(closes: number[], window = 30): Array<number | null> {
  const vols: Array<number | null> = Array(closes.length).fill(null);
  for (let i = 0; i < closes.length; i += 1) {
    vols[i] = realizedVol(closes.slice(Math.max(0, i - window), i + 1), window);
  }
  return vols;
}

function featuresAt(
  closes: Array<{ date: string; close: number }>,
  index: number,
  vols: Array<number | null>,
): number[] | null {
  if (index < 30) return null;
  const price = closes[index].close;
  const r = (days: number) => {
    const prior = closes[index - days]?.close;
    if (!prior) return 0;
    return Math.log(price / prior);
  };
  const vol = vols[index];
  if (vol == null) return null;
  return [1, r(1), r(7), r(30), vol];
}

function sigmoid(z: number): number {
  if (z >= 0) {
    const ez = Math.exp(-z);
    return 1 / (1 + ez);
  }
  const ez = Math.exp(z);
  return ez / (1 + ez);
}

function fitLogit(samples: Sample[]): number[] {
  const weights = [0, 0, 0, 0, 0];
  if (samples.length === 0) return weights;
  const lr = 0.15;
  const l2 = 0.02;
  for (let epoch = 0; epoch < 25; epoch += 1) {
    const grad = [0, 0, 0, 0, 0];
    for (const sample of samples) {
      const z = weights.reduce((sum, weight, i) => sum + weight * sample.x[i], 0);
      const err = sigmoid(z) - sample.y;
      for (let i = 0; i < weights.length; i += 1) grad[i] += err * sample.x[i];
    }
    for (let i = 0; i < weights.length; i += 1) {
      weights[i] -= lr * (grad[i] / samples.length + l2 * weights[i]);
    }
  }
  return weights;
}

function addUtcDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

/** Train only on labels whose horizon has already settled before asOf. */
export function trainingSamples(
  history: PriceSample[],
  asOf: Date,
  horizonDays: number,
): Sample[] {
  const closes = dailyCloses(history);
  const vols = rollingVol(closes.map((row) => row.close));
  const byDate = new Map(closes.map((row) => [row.date, row.close]));
  const asOfDate = asOf.toISOString().slice(0, 10);
  const samples: Sample[] = [];
  for (let i = 0; i < closes.length; i += 1) {
    const start = closes[i];
    const endDate = addUtcDays(start.date, horizonDays);
    if (endDate > asOfDate) continue;
    const end = byDate.get(endDate);
    const x = featuresAt(closes, i, vols);
    if (end == null || x == null) continue;
    samples.push({ x, y: end > start.close ? 1 : 0 });
  }
  return samples;
}

export function mlProbabilities(input: AlgorithmInput): HorizonProbabilities {
  return mlProbabilitiesWithWeights(input, trainMlWeights(input));
}

export function trainMlWeights(input: AlgorithmInput): Record<HorizonId, number[] | null> {
  const weights = {} as Record<HorizonId, number[] | null>;
  for (const horizon of HORIZONS) {
    const samples = trainingSamples(input.history, input.asOf, horizon.days);
    weights[horizon.id] = samples.length < 12 ? null : fitLogit(samples);
  }
  return weights;
}

export function mlProbabilitiesWithWeights(
  input: AlgorithmInput,
  weights: Record<HorizonId, number[] | null>,
): HorizonProbabilities {
  const closes = dailyCloses(input.history);
  const lastIndex = closes.length - 1;
  const vols: Array<number | null> = [];
  vols[lastIndex] = realizedVol(closes.slice(-31).map((row) => row.close));
  const x = lastIndex >= 0 ? featuresAt(closes, lastIndex, vols) : null;
  const out = {} as HorizonProbabilities;
  for (const horizon of HORIZONS) {
    const w = weights[horizon.id];
    if (!x || !w) {
      out[horizon.id] = 0.5;
      continue;
    }
    const z = w.reduce((sum, weight, i) => sum + weight * x[i], 0);
    out[horizon.id] = clampProb(sigmoid(z));
  }
  return out;
}

export function optionsProbabilities(input: AlgorithmInput): HorizonProbabilities | null {
  if (!input.options || !(input.options.impliedVolPct > 0)) return null;
  const sigma = input.options.impliedVolPct / 100;
  const out = {} as HorizonProbabilities;
  for (const horizon of HORIZONS) {
    const t = horizon.days / 365;
    const d2 = (-0.5 * sigma * sigma * t) / (sigma * Math.sqrt(t));
    out[horizon.id] = clampProb(normalCdf(d2));
  }
  return out;
}

export function blendProbabilities(parts: Array<HorizonProbabilities | null>): HorizonProbabilities {
  const out = {} as HorizonProbabilities;
  for (const horizon of HORIZONS) {
    const values = parts.flatMap((part) => (part ? [part[horizon.id]] : []));
    out[horizon.id] = values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0.5;
  }
  return out;
}

/** The volatility, machine-learning and blended models need a year of daily closes, up to date. */
export function hasDailyHistory(history: PriceSample[], asOf: Date): boolean {
  const seen = visibleHistory(history, asOf);
  return seen.length >= 366 && asOf.getTime() - seen[seen.length - 1].at <= 24 * 60 * 60 * 1000;
}

/** Entrants that can still publish when the daily closes are unavailable. */
export const NO_HISTORY_ENTRANT_IDS = [ALWAYS_UP_ID, MOMENTUM_ID, FADE_ID, OPTIONS_ID];

export type EntrantForecast = {
  id: string;
  version: number;
  name: string;
  probabilities: HorizonProbabilities;
};

export function runAlgorithms(
  raw: AlgorithmInput,
  cachedMlWeights?: Record<HorizonId, number[] | null>,
): EntrantForecast[] {
  assertNoLookahead(raw);
  const input = prepareInput(raw);
  const always = alwaysUpProbabilities();
  const momentum = momentumProbabilities(input);
  const fade = fadeProbabilities(momentum);
  const volatility = volatilityProbabilities(input);
  const ml = cachedMlWeights ? mlProbabilitiesWithWeights(input, cachedMlWeights) : mlProbabilities(input);
  const options = optionsProbabilities(input);
  // blend@1 stays the original mix. Fade is a rival, not an input.
  const blend = blendProbabilities([always, momentum, volatility, ml, options]);

  const forecasts: EntrantForecast[] = [
    { id: ALWAYS_UP_ID, version: 1, name: "Always up", probabilities: always },
    { id: MOMENTUM_ID, version: 1, name: "24-hour momentum", probabilities: momentum },
    { id: FADE_ID, version: 1, name: "Fade the bot", probabilities: fade },
    { id: VOLATILITY_ID, version: 1, name: "Volatility model", probabilities: volatility },
    { id: ML_ID, version: 1, name: "Machine learning", probabilities: ml },
    { id: BLEND_ID, version: 1, name: "Blend", probabilities: blend },
  ];
  if (options) {
    forecasts.push({ id: OPTIONS_ID, version: 1, name: "Options-implied odds", probabilities: options });
  }
  return forecasts;
}

export function callFromProbability(probabilityUp: number): "up" | "down" {
  return probabilityUp >= 0.5 ? "up" : "down";
}

export function momentumCall(changePct: number): "up" | "down" {
  return predictNextDay(changePct);
}
