// Recomputes the walk-forward backtest shown on /leaderboard. Run it after changing an algorithm or
// the backtest dates: npm run backtest
// It is far too heavy for the web server, which has half a CPU core.
import { writeFileSync } from "node:fs";
import { BACKTEST_END, BACKTEST_START } from "../src/lib/backtest.ts";
import { fetchDvolHistory } from "../src/lib/options-odds.ts";
import { fetchCoinbaseDailyCloses } from "../src/lib/prices.ts";
import { walkForwardBacktest } from "../src/lib/walk-forward.ts";

const from = new Date(Date.parse(`${BACKTEST_START}T00:00:00Z`) - 365 * 86_400_000).toISOString().slice(0, 10);
const [closes, dvol] = await Promise.all([
  fetchCoinbaseDailyCloses(from, BACKTEST_END),
  fetchDvolHistory(Date.parse(`${BACKTEST_START}T00:00:00Z`), Date.parse(`${BACKTEST_END}T00:00:00Z`)),
]);
const scores = await walkForwardBacktest(closes, dvol);
const out = new URL("../src/lib/walk-forward-scores.json", import.meta.url);
writeFileSync(out, `${JSON.stringify({ start: BACKTEST_START, end: BACKTEST_END, scores }, null, 2)}\n`);
console.log(`Scored ${Object.keys(scores).length} algorithms on ${closes.length} days`);
