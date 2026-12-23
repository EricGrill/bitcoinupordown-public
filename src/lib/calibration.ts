import type { SettledPrediction } from "./score.ts";

export type CalibrationBucket = {
  lowerBound: number;
  upperBound: number;
  sampleSize: number;
  averageProbabilityUp: number | null;
  actualUpRate: number | null;
};

export function calibrationByDecile(
  rows: Array<Pick<SettledPrediction, "actual" | "probabilityUp">>,
): CalibrationBucket[] {
  const buckets = Array.from({ length: 10 }, (_, index) => ({
    lowerBound: index / 10,
    upperBound: (index + 1) / 10,
    sampleSize: 0,
    probabilityUpTotal: 0,
    upOutcomes: 0,
  }));

  for (const row of rows) {
    const probabilityUp = row.probabilityUp;
    if (probabilityUp == null || !Number.isFinite(probabilityUp) || probabilityUp < 0 || probabilityUp > 1) continue;
    const index = Math.min(9, Math.floor(probabilityUp * 10));
    buckets[index].sampleSize += 1;
    buckets[index].probabilityUpTotal += probabilityUp;
    if (row.actual === "up") buckets[index].upOutcomes += 1;
  }

  return buckets.map((bucket) => ({
    lowerBound: bucket.lowerBound,
    upperBound: bucket.upperBound,
    sampleSize: bucket.sampleSize,
    averageProbabilityUp: bucket.sampleSize ? bucket.probabilityUpTotal / bucket.sampleSize : null,
    actualUpRate: bucket.sampleSize ? bucket.upOutcomes / bucket.sampleSize : null,
  }));
}
