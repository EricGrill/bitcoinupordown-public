export const PREDICTION_HOUR_ET = 9;
export const PREDICTION_TIME_ZONE = "America/New_York";

/** Exchanges need a moment to publish the minute that ends at 9:00, so the job starts this long after it. */
export const PRICE_READY_MS = 30_000;

export type PredictionWindow = {
  id: string;
  start: Date;
  end: Date;
};

type ZoneParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
};

function partsInZone(date: Date, timeZone: string): ZoneParts {
  const map: Record<string, string> = {};
  for (const part of new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date)) {
    if (part.type !== "literal") map[part.type] = part.value;
  }
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour),
    minute: Number(map.minute),
    second: Number(map.second),
  };
}

function ymd(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function addCalendarDays(year: number, month: number, day: number, delta: number) {
  const shifted = new Date(Date.UTC(year, month - 1, day + delta));
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
  };
}

export function zonedTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute = 0,
  timeZone = PREDICTION_TIME_ZONE,
): Date {
  let utc = Date.UTC(year, month - 1, day, hour, minute, 0);
  for (let i = 0; i < 4; i += 1) {
    const parts = partsInZone(new Date(utc), timeZone);
    const asIfUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
    const wanted = Date.UTC(year, month - 1, day, hour, minute, 0);
    utc += wanted - asIfUtc;
  }
  return new Date(utc);
}

export function currentPredictionWindow(now: Date): PredictionWindow {
  const parts = partsInZone(now, PREDICTION_TIME_ZONE);
  const startDay =
    parts.hour < PREDICTION_HOUR_ET
      ? addCalendarDays(parts.year, parts.month, parts.day, -1)
      : { year: parts.year, month: parts.month, day: parts.day };
  const endDay = addCalendarDays(startDay.year, startDay.month, startDay.day, 1);
  return {
    id: ymd(startDay.year, startDay.month, startDay.day),
    start: zonedTimeToUtc(startDay.year, startDay.month, startDay.day, PREDICTION_HOUR_ET),
    end: zonedTimeToUtc(endDay.year, endDay.month, endDay.day, PREDICTION_HOUR_ET),
  };
}

export function windowForHorizon(now: Date, days: number): PredictionWindow {
  const current = currentPredictionWindow(now);
  const [year, month, day] = current.id.split("-").map(Number);
  const endDay = addCalendarDays(year, month, day, days);
  return {
    id: current.id,
    start: current.start,
    end: zonedTimeToUtc(endDay.year, endDay.month, endDay.day, PREDICTION_HOUR_ET),
  };
}

export function nineAmDaysBefore(start: Date, days: number): Date {
  const parts = partsInZone(start, PREDICTION_TIME_ZONE);
  const previous = addCalendarDays(parts.year, parts.month, parts.day, -days);
  return zonedTimeToUtc(previous.year, previous.month, previous.day, PREDICTION_HOUR_ET);
}

export function previousNineAm(start: Date): Date {
  return nineAmDaysBefore(start, 1);
}

export function nextPredictionInstant(now: Date): Date {
  const parts = partsInZone(now, PREDICTION_TIME_ZONE);
  const todayNine = zonedTimeToUtc(parts.year, parts.month, parts.day, PREDICTION_HOUR_ET);
  if (now.getTime() < todayNine.getTime()) return todayNine;
  const tomorrow = addCalendarDays(parts.year, parts.month, parts.day, 1);
  return zonedTimeToUtc(tomorrow.year, tomorrow.month, tomorrow.day, PREDICTION_HOUR_ET);
}

/** Milliseconds until the next 9:00 AM Eastern lock, using America/New_York so DST stays honest. */
export function msUntilNextLock(now: Date): number {
  return Math.max(0, nextPredictionInstant(now).getTime() - now.getTime());
}

export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return `${hours}h ${String(minutes).padStart(2, "0")}m ${String(seconds).padStart(2, "0")}s`;
}

export function isBeforeDailyLock(now: Date): boolean {
  const parts = partsInZone(now, PREDICTION_TIME_ZONE);
  const todayNine = zonedTimeToUtc(parts.year, parts.month, parts.day, PREDICTION_HOUR_ET);
  return now.getTime() < todayNine.getTime();
}
