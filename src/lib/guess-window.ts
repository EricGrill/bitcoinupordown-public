import { currentPredictionWindow, nextPredictionInstant, windowForHorizon } from "./clock.ts";
import { HORIZONS, type HorizonId } from "./horizons.ts";
import type { GuessPhase } from "./guess-protocol.ts";

export type GuessRound = {
  windowId: string;
  lockAt: string;
  settleAt: string;
  phase: GuessPhase;
};

export function commitRound(now: Date): GuessRound {
  const lockAt = nextPredictionInstant(now);
  const window = currentPredictionWindow(lockAt);
  return {
    windowId: window.id,
    lockAt: window.start.toISOString(),
    settleAt: window.end.toISOString(),
    phase: "commit",
  };
}

export function revealRound(now: Date): GuessRound {
  const window = currentPredictionWindow(now);
  const phase: GuessPhase = now.getTime() >= window.end.getTime() ? "settled" : "reveal";
  return {
    windowId: window.id,
    lockAt: window.start.toISOString(),
    settleAt: window.end.toISOString(),
    phase,
  };
}

export function phaseForWindow(windowId: string, now: Date, settleAt: Date, lockAt: Date): GuessPhase {
  if (now.getTime() < lockAt.getTime()) return "commit";
  if (now.getTime() < settleAt.getTime()) return "reveal";
  return "settled";
}

export function windowTimes(windowId: string, now: Date): { lockAt: Date; settleAt: Date } {
  const [year, month, day] = windowId.split("-").map(Number);
  if (!year || !month || !day) throw new Error("window id must be YYYY-MM-DD");
  const probe = currentPredictionWindow(new Date(Date.UTC(year, month - 1, day, 16, 0, 0)));
  if (probe.id !== windowId) {
    // Probe at 16:00 UTC, which is always after 9 AM Eastern on that calendar day.
    throw new Error(`could not resolve window ${windowId} at ${now.toISOString()}`);
  }
  return { lockAt: probe.start, settleAt: probe.end };
}

/** Lock and settle times for one horizon of a window. The lock is always 9:00 AM Eastern on the window day. */
export function horizonTimes(windowId: string, horizon: HorizonId, now: Date): { lockAt: Date; settleAt: Date } {
  const { lockAt } = windowTimes(windowId, now);
  const days = HORIZONS.find((row) => row.id === horizon)?.days ?? 1;
  return { lockAt, settleAt: windowForHorizon(lockAt, days).end };
}
