import { MOMENTUM_ID, ALWAYS_UP_ID } from "./algorithms.ts";
import { WALK_FORWARD_SCORES } from "./walk-forward-live.ts";

export type ChallengeScore = {
  hitRate: number | null;
  hits: number;
  settled: number;
  alwaysUpHitRate: number | null;
};

export type ChallengeCopy = {
  headline: string;
  detail: string;
};

function pct(value: number | null): string {
  return value == null ? "—" : `${(value * 100).toFixed(1)}%`;
}

function sample(hits: number, settled: number): string {
  return `${hits.toLocaleString("en-US")} of ${settled.toLocaleString("en-US")}`;
}

/** Homepage challenge copy. The claim follows the saved 1-day house backtest. */
export function houseChallengeCopy(score: ChallengeScore): ChallengeCopy {
  const hitLabel = pct(score.hitRate);
  const alwaysLabel = pct(score.alwaysUpHitRate);
  const counted = sample(score.hits, score.settled);
  const detail =
    score.hitRate == null
      ? "The saved 1-day backtest is not available yet. Live scores are listed separately below."
      : `Backtest: the house 1-day call was right ${hitLabel} of the time (${counted}). Always saying up got ${alwaysLabel}. These are saved backtest scores, not the live record.`;

  if (score.hitRate != null && score.hitRate < 0.5) {
    return {
      headline: "Our bot is worse than a coin flip. Can you beat it?",
      detail,
    };
  }

  return {
    headline: "Our bot beat a coin flip in the backtest. Can you beat it?",
    detail,
  };
}

export function savedHouseChallengeScore(): ChallengeScore {
  const house = WALK_FORWARD_SCORES[MOMENTUM_ID]?.["1d"];
  const alwaysUp = WALK_FORWARD_SCORES[ALWAYS_UP_ID]?.["1d"];
  return {
    hitRate: house?.hitRate ?? null,
    hits: house?.hits ?? 0,
    settled: house?.settled ?? 0,
    alwaysUpHitRate: alwaysUp?.hitRate ?? null,
  };
}

export function savedHouseChallengeCopy(): ChallengeCopy {
  return houseChallengeCopy(savedHouseChallengeScore());
}
