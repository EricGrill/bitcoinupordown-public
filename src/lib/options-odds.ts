import type { OptionsSurface } from "./algorithms.ts";

const DVOL = "https://www.deribit.com/api/v2/public/get_volatility_index_data";

export type DvolPoint = { at: number; impliedVolPct: number };

async function readJson(url: string): Promise<unknown> {
  const response = await fetch(url, {
    headers: { accept: "application/json", "user-agent": "bitcoinupordown.com" },
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Deribit returned ${response.status}`);
  return response.json();
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Deribit stamps a daily row at the start of its day, but the close is only known when that day ends. */
export function dvolPoint(row: number[]): DvolPoint {
  return { at: Number(row[0]) + DAY_MS, impliedVolPct: Number(row[4]) };
}

export async function fetchDvolHistory(startMs: number, endMs: number): Promise<DvolPoint[]> {
  const points: DvolPoint[] = [];
  let cursorEnd = endMs;
  for (let page = 0; page < 8; page += 1) {
    const url = `${DVOL}?currency=BTC&start_timestamp=${startMs}&end_timestamp=${cursorEnd}&resolution=1D`;
    const payload = (await readJson(url)) as {
      result?: { data?: number[][]; continuation?: number | null };
    };
    const data = payload.result?.data ?? [];
    for (const row of data) {
      const point = dvolPoint(row);
      if (Number.isFinite(point.at) && point.impliedVolPct > 0) points.push(point);
    }
    const continuation = payload.result?.continuation;
    if (!continuation || data.length === 0) break;
    cursorEnd = continuation;
  }
  const byAt = new Map(points.map((point) => [point.at, point]));
  return [...byAt.values()].sort((a, b) => a.at - b.at);
}

export function dvolAtOrBefore(history: DvolPoint[], asOf: Date): OptionsSurface | null {
  const cutoff = asOf.getTime();
  let found: DvolPoint | null = null;
  for (const point of history) {
    if (point.at > cutoff) break;
    found = point;
  }
  if (!found) return null;
  return { asOf: found.at, impliedVolPct: found.impliedVolPct, source: "deribit-dvol" };
}

export async function fetchDvolAt(asOf: Date): Promise<OptionsSurface | null> {
  const end = asOf.getTime();
  const start = end - 10 * 24 * 60 * 60 * 1000;
  const history = await fetchDvolHistory(start, end);
  return dvolAtOrBefore(history, asOf);
}
