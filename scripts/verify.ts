#!/usr/bin/env node
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fetchDvolAt } from "../src/lib/options-odds.ts";
import { fetchCoinbaseDailyCloses } from "../src/lib/prices.ts";
import { fetchExchangePriceAt } from "../src/lib/settlement-price.ts";
import {
  formatVerifyResult,
  siteSource,
  verifyDay,
  type NostrLog,
  type VerifyOptions,
  type VerifySource,
} from "../src/lib/verify-core.ts";

const USAGE = `Check our calls yourself.

  npm run verify                         every day so far
  npm run verify -- --date 2026-12-23    one day
  npm run verify -- --dir ./attest       files you downloaded, laid out as on the server
  npm run verify -- --skip-exchanges     do not ask the exchanges again

Exit code 0 means nothing failed. WAIT means a proof or result is not due yet.`;

function option(name: string): string | undefined {
  const at = process.argv.indexOf(name);
  return at === -1 ? undefined : process.argv[at + 1];
}

function folderSource(dir: string): VerifySource {
  const read = async (path: string): Promise<Uint8Array | null> => {
    try {
      return new Uint8Array(await readFile(join(dir, path)));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  };
  const days = async (kind: string) =>
    (await readdir(join(dir, kind)).catch(() => [] as string[]))
      .filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/.test(name))
      .map((name) => name.slice(0, 10))
      .sort();
  return {
    dates: async () => ({ calls: await days("calls"), settlements: await days("settlements") }),
    file: (kind, date) => read(`${kind}/${date}.json`),
    proof: (kind, date) => read(`${kind}/${date}.json.ots`),
    nostr: async () => {
      const bytes = await read("nostr.json");
      return bytes ? (JSON.parse(new TextDecoder().decode(bytes)) as NostrLog) : {};
    },
  };
}

function once<T>(load: (...args: never[]) => Promise<T>): typeof load {
  const known = new Map<string, Promise<T>>();
  return (...args) => {
    const key = JSON.stringify(args);
    if (!known.has(key)) known.set(key, load(...args));
    return known.get(key)!;
  };
}

async function main() {
  if (process.argv.includes("--help") || process.argv.includes("-h")) return console.log(USAGE);
  const dir = option("--dir");
  const source = dir ? folderSource(dir) : siteSource((option("--base") ?? "https://bitcoinupordown.com").replace(/\/$/, ""));
  const date = option("--date");
  const days = date ? [date] : (await source.dates()).calls;
  if (days.length === 0) throw new Error("no calls files found");

  const options: VerifyOptions = process.argv.includes("--skip-exchanges")
    ? {}
    : {
        exchangePrice: once(fetchExchangePriceAt) as typeof fetchExchangePriceAt,
        dailyCloses: once(fetchCoinbaseDailyCloses) as typeof fetchCoinbaseDailyCloses,
        optionsAt: fetchDvolAt,
      };
  let failed = 0;
  for (const day of days) {
    const result = await verifyDay(source, day, options);
    console.log(formatVerifyResult(result));
    if (!result.ok) failed += 1;
  }
  console.log(failed ? `\n${failed} of ${days.length} days FAILED` : `\nNothing failed in ${days.length} day${days.length === 1 ? "" : "s"}.`);
  process.exitCode = failed ? 1 : 0;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 2;
});
