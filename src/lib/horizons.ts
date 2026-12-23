export const HORIZONS = [
  { id: "1d", label: "1 day", days: 1 },
  { id: "7d", label: "1 week", days: 7 },
  { id: "30d", label: "1 month", days: 30 },
  { id: "365d", label: "1 year", days: 365 },
] as const;

export type HorizonId = (typeof HORIZONS)[number]["id"];

export function isHorizonId(value: string): value is HorizonId {
  return HORIZONS.some((horizon) => horizon.id === value);
}
