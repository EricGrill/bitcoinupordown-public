import { directionFromPrices, percentChange, type Direction } from "./direction.ts";

export type PricePoint = { t: number; price: number };

export const WINDOWS = [
  { id: "24h", label: "Last 24 hours", ms: 24 * 60 * 60 * 1000 },
  { id: "7d", label: "Last week", ms: 7 * 24 * 60 * 60 * 1000 },
  { id: "30d", label: "Last month", ms: 30 * 24 * 60 * 60 * 1000 },
  { id: "365d", label: "Last year", ms: 365 * 24 * 60 * 60 * 1000 },
] as const;

export type WindowId = (typeof WINDOWS)[number]["id"];

export type WindowSummary = {
  id: WindowId;
  label: string;
  startPrice: number;
  endPrice: number;
  changePct: number;
  direction: Direction;
  down: boolean;
};

export type MarketSummary = {
  asOf: string;
  priceUsd: number;
  windows: Record<WindowId, WindowSummary>;
};

export function priceAtOrBefore(points: PricePoint[], target: number): PricePoint | null {
  let chosen: PricePoint | null = null;
  for (const point of points) {
    if (point.t <= target && (!chosen || point.t > chosen.t)) {
      chosen = point;
    }
  }
  return chosen;
}

export function latestPoint(points: PricePoint[]): PricePoint | null {
  if (points.length === 0) return null;
  return points.reduce((best, point) => (point.t > best.t ? point : best));
}

export function summarizeWindows(points: PricePoint[], now: number): MarketSummary {
  const latest = latestPoint(points);
  if (!latest) {
    throw new Error("No Bitcoin prices available");
  }
  const windows = {} as Record<WindowId, WindowSummary>;
  for (const window of WINDOWS) {
    const start = priceAtOrBefore(points, now - window.ms) ?? points[0];
    const changePct = percentChange(start.price, latest.price);
    const direction = directionFromPrices(start.price, latest.price);
    windows[window.id] = {
      id: window.id,
      label: window.label,
      startPrice: start.price,
      endPrice: latest.price,
      changePct,
      direction,
      down: direction === "down",
    };
  }
  return {
    asOf: new Date(now).toISOString(),
    priceUsd: latest.price,
    windows,
  };
}
