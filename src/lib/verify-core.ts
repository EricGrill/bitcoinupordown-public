import { verifyEvent, type Event as NostrEvent } from "nostr-tools/pure";
import type { OptionsSurface } from "./algorithms.ts";
import type { CallsAttestFile, SettlementAttestFile } from "./attest.ts";
import type { DailyClose } from "./backtest.ts";
import { PROBABILITY_TOLERANCE, matches, recomputeEntrants, unpackCloses, type CallInputsFile } from "./call-inputs.ts";
import { currentPredictionWindow, nineAmDaysBefore, windowForHorizon, zonedTimeToUtc } from "./clock.ts";
import { percentChange } from "./direction.ts";
import { HORIZONS, type HorizonId } from "./horizons.ts";
import { fetchBlockHeader, readOtsProof, sha256, toHex, type BlockHeader } from "./ots-verify.ts";
import { algorithmFor, predictNextDay, probabilityUpFromChange } from "./predict.ts";
import type { PriceRecord } from "./price-quotes.ts";
import { SITE_PUBKEY } from "./public-source.ts";
import { scorePrediction } from "./score.ts";
import {
  MEDIAN_RULE_START,
  MIN_SETTLEMENT_EXCHANGES,
  SETTLEMENT_EXCHANGES,
  medianPrice,
  priceRuleFor,
  type ExchangeQuote,
  type SettlementExchange,
} from "./settlement-price.ts";

export type CheckStatus = "pass" | "fail" | "wait" | "note";
export type Check = { check: string; status: CheckStatus; detail: string };
export type VerifyResult = { ok: boolean; date: string; checks: Check[] };

export type FileKind = "calls" | "settlements";
export type NostrLog = Partial<Record<FileKind, Record<string, { event: NostrEvent }>>>;

/** Where the public files come from: the live site, a folder, or a test. */
export type VerifySource = {
  dates(): Promise<Record<FileKind, string[]>>;
  file(kind: FileKind | "inputs", date: string): Promise<Uint8Array | null>;
  proof(kind: FileKind, date: string): Promise<Uint8Array | null>;
  nostr(): Promise<NostrLog>;
};

export type VerifyOptions = {
  now?: Date;
  pubkey?: string;
  blockHeader?: (height: number) => Promise<BlockHeader | null>;
  /** Ask the exchanges again. Left out in a browser, because most exchanges do not allow it there. */
  exchangePrice?: (exchange: SettlementExchange, at: Date) => Promise<number>;
  dailyCloses?: (from: string, to: string) => Promise<DailyClose[]>;
  optionsAt?: (at: Date) => Promise<OptionsSurface | null>;
};

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
/** Exchanges sometimes correct an old candle by a hair, so allow 0.01%. */
const REFETCH_TOLERANCE = 0.0001;

const near = (a: number, b: number, tolerance: number) =>
  Math.abs(a - b) <= tolerance * Math.max(1, Math.abs(a), Math.abs(b));
const same = (a: number, b: number) => near(a, b, 1e-12);

function nineAm(date: string): Date {
  const [year, month, day] = date.split("-").map(Number);
  return zonedTimeToUtc(year, month, day, 9);
}

export async function verifyDay(source: VerifySource, date: string, options: VerifyOptions = {}): Promise<VerifyResult> {
  const now = options.now ?? new Date();
  const checks: Check[] = [];
  const add = (check: string, status: CheckStatus, detail: string) => checks.push({ check, status, detail });
  /** Collect problems for one check, then report one pass or each specific failure. */
  const report = (check: string, problems: string[], passed: string) => {
    if (problems.length === 0) add(check, "pass", passed);
    for (const problem of problems) add(check, "fail", problem);
  };
  const finish = () => ({ ok: checks.every((row) => row.status !== "fail"), date, checks });

  const dates = await source.dates();
  const nostr = await source.nostr();
  const asOf = nineAm(date);

  /** Hash chain, Bitcoin proof and signed post for one file. */
  const openFile = async <T extends { date: string; previousHash: string | null }>(
    kind: FileKind,
    day: string,
  ): Promise<{ file: T; hash: string } | null> => {
    const name = `${kind === "calls" ? "calls" : "settlement"} file ${day}`;
    const bytes = await source.file(kind, day);
    if (!bytes) {
      add(`${kind}-file`, "fail", `${name} is missing`);
      return null;
    }
    let file: T;
    try {
      file = JSON.parse(new TextDecoder().decode(bytes)) as T;
    } catch {
      add(`${kind}-file`, "fail", `${name} is not valid JSON`);
      return null;
    }
    if (file.date !== day) add(`${kind}-file`, "fail", `${name} says it is for ${file.date}`);
    const hash = toHex(await sha256(bytes));
    const old = now.getTime() - nineAm(day).getTime() > DAY_MS;

    const previous = dates[kind].filter((id) => id < day).sort().at(-1);
    const previousBytes = previous ? await source.file(kind, previous) : null;
    const expected = previousBytes ? toHex(await sha256(previousBytes)) : null;
    report(
      "hash-chain",
      file.previousHash === expected ? [] : [`${name} does not match the hash of ${previous ?? "an empty history"}`],
      previous ? `${name} links to ${previous}` : `${name} is the first in the chain`,
    );

    await checkProof(kind, day, name, hash, old);

    const event = nostr[kind]?.[day]?.event;
    if (!event) add("nostr-signature", old ? "fail" : "wait", `no signed post for ${name}`);
    else {
      const problems: string[] = [];
      if (event.pubkey !== (options.pubkey ?? SITE_PUBKEY)) problems.push(`the post for ${name} uses a different key`);
      // Drop any cached verdict that came along with the event.
      if (!verifyEvent(JSON.parse(JSON.stringify(event)) as NostrEvent)) {
        problems.push(`the signature on the post for ${name} is not valid`);
      }
      if (event.tags.find((tag) => tag[0] === "x")?.[1] !== hash) {
        problems.push(`the signed post names a different hash than ${name}`);
      }
      report("nostr-signature", problems, `${name} is signed by the site key`);
    }
    return { file, hash };
  };

  const checkProof = async (kind: FileKind, day: string, name: string, hash: string, old: boolean) => {
    const bytes = await source.proof(kind, day);
    if (!bytes) return add("bitcoin-proof", old ? "fail" : "wait", `no Bitcoin proof for ${name}`);
    try {
      const proof = await readOtsProof(bytes);
      if (proof.fileDigest !== hash) return add("bitcoin-proof", "fail", `the Bitcoin proof is for a different file than ${name}`);
      if (proof.bitcoin.length === 0) {
        return add("bitcoin-proof", "wait", `${name} is sent for timestamping but not in a Bitcoin block yet`);
      }
      const first = proof.bitcoin.reduce((a, b) => (b.height < a.height ? b : a));
      const block = await (options.blockHeader ?? fetchBlockHeader)(first.height);
      if (!block) return add("bitcoin-proof", "wait", `no block explorer answered, so block ${first.height} is unchecked`);
      if (block.merkleRoot !== first.merkleRoot) {
        return add("bitcoin-proof", "fail", `the Bitcoin proof for ${name} does not lead to block ${first.height}`);
      }
      const when = `${new Date(block.time * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`;
      add("bitcoin-proof", "pass", `${name} is in Bitcoin block ${first.height}, ${when} (${block.sources.join(", ")})`);
      if (kind === "calls" && block.time * 1000 >= windowForHorizon(asOf, 1).end.getTime()) {
        add("bitcoin-proof", "note", `block ${first.height} came after the 1-day result, so it does not prove that call was early`);
      }
    } catch (error) {
      add("bitcoin-proof", "fail", `the Bitcoin proof for ${name} cannot be read: ${error instanceof Error ? error.message : error}`);
    }
  };

  /** The scoring rule: a median of at least three known exchanges, or Coinbase for the earliest calls. */
  const quoteProblems = (label: string, price: number, quotes: ExchangeQuote[] | undefined, callDate: string): string[] => {
    const names = (quotes ?? []).map((quote) => quote.exchange);
    if (!quotes || names.length === 0) return [`${label} has no exchange prices behind it`];
    if (new Set(names).size !== names.length || names.some((name) => !SETTLEMENT_EXCHANGES.includes(name))) {
      return [`${label} lists an unknown or repeated exchange`];
    }
    if (priceRuleFor(callDate) === "coinbase") {
      return names.join() === "coinbase" && same(quotes[0].price, price) ? [] : [`${label} is not the Coinbase price`];
    }
    if (names.length < MIN_SETTLEMENT_EXCHANGES) return [`${label} uses only ${names.length} exchanges`];
    const median = medianPrice(quotes.map((quote) => quote.price));
    return same(median, price) ? [] : [`${label} is ${price} but the median of its exchanges is ${median}`];
  };

  const refetched: string[] = [];
  let compared = 0;
  const refetch = async (label: string, at: Date, quotes: ExchangeQuote[] | undefined) => {
    const ask = options.exchangePrice;
    if (!ask) return;
    await Promise.all(
      (quotes ?? []).map(async ({ exchange, price }) => {
        const again = await ask(exchange, at).catch(() => null);
        if (again == null) return;
        compared += 1;
        if (!near(again, price, REFETCH_TOLERANCE)) {
          refetched.push(`${label}: ${exchange} now says ${again}, but we published ${price}`);
        }
      }),
    );
  };

  const opened = await openFile<CallsAttestFile>("calls", date);
  if (!opened) return finish();
  const calls = opened.file;
  const callRows = Array.isArray(calls.calls) ? calls.calls : [];
  const byHorizon = new Map(callRows.map((row) => [row.horizon, row]));

  const shape: string[] = [];
  if (callRows.length !== HORIZONS.length) shape.push(`expected ${HORIZONS.length} calls, found ${callRows.length}`);
  for (const horizon of HORIZONS) {
    const row = byHorizon.get(horizon.id);
    if (!row) shape.push(`the ${horizon.id} call is missing`);
    else if (
      row.algorithm !== algorithmFor(horizon.id) ||
      row.time !== asOf.toISOString() ||
      row.endsAt !== windowForHorizon(asOf, horizon.days).end.toISOString()
    ) {
      shape.push(`the ${horizon.id} call has the wrong algorithm or times`);
    }
  }
  report("calls-file", shape, "four calls, made and ending at 9:00 AM Eastern");

  const inputs = await openInputs(calls.inputsHash);
  if (inputs) {
    await checkInputs(inputs);
  }
  await checkScores();

  if (options.exchangePrice) {
    if (refetched.length === 0 && compared === 0) add("exchange-prices", "note", "no exchange answered, so prices were not checked again");
    else report("exchange-prices", refetched, `${compared} published prices match what the exchanges say now`);
  }
  return finish();

  async function openInputs(expectedHash: string | undefined): Promise<CallInputsFile | null> {
    const bytes = await source.file("inputs", date);
    if (!bytes) {
      add("inputs", "fail", `the input prices for ${date} are missing, so the call cannot be recomputed`);
      return null;
    }
    if (expectedHash) {
      if (toHex(await sha256(bytes)) !== expectedHash) {
        add("inputs", "fail", `the input prices for ${date} changed after the calls file named their hash`);
        return null;
      }
      add("inputs", "pass", "the input prices match the hash in the calls file");
    } else if (date >= MEDIAN_RULE_START) {
      add("inputs", "fail", `the calls file for ${date} does not name its input prices`);
    } else {
      add("inputs", "note", "this day is older than published inputs; they were added later and no hash covers them");
    }
    try {
      return JSON.parse(new TextDecoder().decode(bytes)) as CallInputsFile;
    } catch {
      add("inputs", "fail", "the inputs file is not valid JSON");
      return null;
    }
  }

  async function checkInputs(file: CallInputsFile) {
    const problems: string[] = [];
    if (file.date !== date || file.asOf !== asOf.toISOString()) problems.push("the inputs file is for another day");
    const wanted: Array<[string, Date, PriceRecord | undefined]> = [
      ["the 9:00 AM price", asOf, file.prices?.start],
      ...HORIZONS.map((horizon): [string, Date, PriceRecord | undefined] => [
        `the ${horizon.id} lookback price`,
        nineAmDaysBefore(asOf, horizon.days),
        file.prices?.[horizon.id],
      ]),
    ];
    for (const [label, at, record] of wanted) {
      if (!record || record.at !== at.toISOString()) problems.push(`${label} is missing or from the wrong time`);
      else problems.push(...quoteProblems(label, record.price, record.quotes, date));
    }
    if (problems.length > 0) return report("price", problems, "");

    const startPrice = file.prices.start.price;
    for (const row of callRows) {
      if (!same(row.price, startPrice)) problems.push(`the ${row.horizon} call starts at ${row.price}, but the inputs say ${startPrice}`);
    }
    report(
      "price",
      problems,
      priceRuleFor(date) === "median" ? "every price is the median of at least three exchanges" : "every price is the Coinbase price",
    );

    const wrong: string[] = [];
    for (const horizon of HORIZONS) {
      const row = byHorizon.get(horizon.id);
      if (!row) continue;
      const change = percentChange(file.prices[horizon.id].price, startPrice);
      const probabilityUp = probabilityUpFromChange(change);
      if (predictNextDay(change) !== row.call) {
        wrong.push(`the ${horizon.id} call is ${row.call}, but the algorithm says ${predictNextDay(change)}`);
      }
      if (!near(probabilityUp, row.probabilityUp, PROBABILITY_TOLERANCE)) {
        wrong.push(`the ${horizon.id} odds are ${row.probabilityUp}, but the algorithm says ${probabilityUp}`);
      }
    }
    report("recomputed-call", wrong, "all four house calls come out the same");

    const rerun = recomputeEntrants(file);
    const entrants = file.entrants ?? [];
    const labelled = entrants.filter((entrant) => !entrant.reproducible).map((entrant) => entrant.id);
    const checked = entrants.filter((entrant) => entrant.reproducible);
    report(
      "algorithms",
      checked
        .filter((entrant) => !matches(entrant.probabilities, rerun[entrant.id]))
        .map((entrant) => `${entrant.id} gives different odds than it published`),
      `${checked.length} algorithms give the odds they published`,
    );
    if (labelled.length > 0) add("algorithms", "note", `labelled as not reproducible: ${labelled.join(", ")}`);

    await Promise.all(wanted.map(([label, at, record]) => refetch(label, at, record?.quotes)));
    await refetchModelInputs(file);
  }

  async function refetchModelInputs(file: CallInputsFile) {
    const closes = unpackCloses(file.closes);
    if (options.dailyCloses && closes.length > 0) {
      const again = await options.dailyCloses(closes[0].date, closes[closes.length - 1].date).catch(() => null);
      const byDate = new Map((again ?? []).map((row) => [row.date, row.close]));
      const off = closes.filter((row) => byDate.has(row.date) && !near(byDate.get(row.date)!, row.close, REFETCH_TOLERANCE));
      if (byDate.size > 0) {
        report(
          "model-inputs",
          off.slice(0, 3).map((row) => `Coinbase's close for ${row.date} is ${byDate.get(row.date)}, but we published ${row.close}`),
          `${closes.length} daily closes match Coinbase`,
        );
      }
    }
    if (options.optionsAt && file.options) {
      const again = await options.optionsAt(asOf).catch(() => null);
      if (again) {
        const agrees = again.asOf === file.options.asOf && near(again.impliedVolPct, file.options.impliedVolPct, REFETCH_TOLERANCE);
        report("model-inputs", agrees ? [] : ["the options volatility differs from Deribit's"], "the options volatility matches Deribit");
      }
    }
  }

  async function checkScores() {
    const waiting: HorizonId[] = [];
    for (const horizon of HORIZONS) {
      const call = byHorizon.get(horizon.id);
      const end = windowForHorizon(asOf, horizon.days).end;
      const day = currentPredictionWindow(end).id;
      if (!call) continue;
      if (!dates.settlements.includes(day)) {
        if (now.getTime() - end.getTime() > HOUR_MS) add("recomputed-score", "fail", `the ${horizon.id} result was due ${day} and is missing`);
        else waiting.push(horizon.id);
        continue;
      }
      const settled = await openFile<SettlementAttestFile>("settlements", day);
      if (!settled) continue;
      const rows = (settled.file.settlements ?? []).filter((row) => row.callDate === date && row.horizon === horizon.id);
      if (rows.length !== 1) {
        add("recomputed-score", "fail", `the settlement file ${day} has ${rows.length} results for the ${horizon.id} call`);
        continue;
      }
      const [row] = rows;
      const problems: string[] = [];
      if (
        row.call !== call.call ||
        !same(row.probabilityUp, call.probabilityUp) ||
        !same(row.startPrice, call.price) ||
        row.algorithm !== call.algorithm
      ) {
        problems.push(`the ${horizon.id} result scores a different call than the one we published`);
      }
      if (row.endPrice == null) problems.push(`the ${horizon.id} result has no end price`);
      else {
        problems.push(...quoteProblems(`the ${horizon.id} end price`, row.endPrice, row.endQuotes, date));
        const score = scorePrediction({ predicted: call.call, startPrice: call.price, endPrice: row.endPrice });
        if (row.actual !== score.actual || row.hit !== score.hit) {
          problems.push(`the ${horizon.id} result says ${row.hit ? "hit" : "miss"}, but the prices say ${score.hit ? "hit" : "miss"}`);
        }
        await refetch(`the ${horizon.id} end price`, end, row.endQuotes);
      }
      report("recomputed-score", problems, `the ${horizon.id} call is a ${row.hit ? "hit" : "miss"}`);
    }
    if (waiting.length > 0) add("recomputed-score", "wait", `not settled yet: ${waiting.join(", ")}`);
  }
}

const MARKS: Record<CheckStatus, string> = { pass: "PASS", fail: "FAIL", wait: "WAIT", note: "NOTE" };

export function formatVerifyResult(result: VerifyResult): string {
  return [
    `${result.date}: ${result.ok ? "nothing failed" : "FAILED"}`,
    ...result.checks.map((row) => `  ${MARKS[row.status]}  ${row.check}: ${row.detail}`),
  ].join("\n");
}

/** Read the public files from the site, in Node or in a browser. */
export function siteSource(base = ""): VerifySource {
  const cache = new Map<string, Promise<Uint8Array | null>>();
  const get = (path: string) => {
    const known = cache.get(path);
    if (known) return known;
    const load = (async () => {
      const response = await fetch(`${base}${path}`, { cache: "no-store" });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`${path} returned ${response.status}`);
      return new Uint8Array(await response.arrayBuffer());
    })();
    cache.set(path, load);
    return load;
  };
  const json = async <T>(path: string): Promise<T> => {
    const bytes = await get(path);
    if (!bytes) throw new Error(`${path} was not found`);
    return JSON.parse(new TextDecoder().decode(bytes)) as T;
  };
  return {
    dates: () => json("/api/attest"),
    file: (kind, date) => get(`/api/attest/${kind}/${date}`),
    proof: (kind, date) => get(`/api/attest/${kind}/${date}/proof`),
    nostr: () => json("/api/attest/nostr"),
  };
}
