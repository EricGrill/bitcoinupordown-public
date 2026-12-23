import { defaultChainInfo, roundAt, roundTime } from "tlock-js";

/** Drand round whose publish time is at or just after `when`. A round before the lock would leak the guess. */
export function roundAtOrAfter(when: Date, chain = defaultChainInfo): number {
  const time = when.getTime();
  const current = roundAt(time, chain);
  return roundTime(chain, current) >= time ? current : current + 1;
}

export function roundPublishTime(round: number, chain = defaultChainInfo): number {
  return roundTime(chain, round);
}
