import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

/** The files that decide a call, its odds, or its score. */
const FILES = [
  "algorithms",
  "backtest",
  "call-inputs",
  "clock",
  "daily-job",
  "direction",
  "horizons",
  "options-odds",
  "predict",
  "price-quotes",
  "score",
  "settlement-price",
  "walk-forward",
];

export async function sourceDigest(): Promise<string> {
  const hash = createHash("sha256");
  for (const name of FILES) {
    hash.update(`${name}\n`).update(await readFile(new URL(`../src/lib/${name}.ts`, import.meta.url)));
  }
  return hash.digest("hex");
}

if (process.argv[1]?.endsWith("source-digest.ts")) console.log(await sourceDigest());
