export type Direction = "up" | "down" | "flat";
export type Call = "up" | "down";

export function percentChange(start: number, end: number): number {
  if (!start) return 0;
  return ((end - start) / start) * 100;
}

export function directionFromChange(changePct: number): Direction {
  if (changePct > 0) return "up";
  if (changePct < 0) return "down";
  return "flat";
}

export function directionFromPrices(start: number, end: number): Direction {
  return directionFromChange(percentChange(start, end));
}
