import { rocCurve, type Prediction } from "./auc.js";

export const STABLE_FPR_CEILING = 0.25;
export const STABLE_TPR_FLOOR = 0.5;

export type OperatingPointStatus = "meets_stable_bar" | "below_stable_bar";

export interface OperatingPoint {
  threshold: number;
  fpr: number;
  tpr: number;
  status: OperatingPointStatus;
}

export function selectOperatingPoint(
  predictions: readonly Prediction[],
  opts: { fpr_ceiling?: number; tpr_floor?: number } = {},
): OperatingPoint | null {
  if (predictions.length === 0) return null;

  const fprCeiling = opts.fpr_ceiling ?? STABLE_FPR_CEILING;
  const tprFloor = opts.tpr_floor ?? STABLE_TPR_FLOOR;

  const curve = rocCurve(predictions);
  const eligible = curve.filter(
    (p) => p.tpr >= tprFloor && p.fpr <= fprCeiling,
  );

  if (eligible.length === 0) {
    // No point clears the bar. Return the least-bad option for reporting
    // (highest TPR among FPR≤ceiling; if none, the threshold with highest TPR).
    const feasibleFpr = curve.filter((p) => p.fpr <= fprCeiling);
    const fallback = feasibleFpr.length > 0 ? feasibleFpr : curve;
    const best = [...fallback].sort((a, b) => b.tpr - a.tpr || a.fpr - b.fpr)[0]!;
    return {
      threshold: best.threshold,
      fpr: best.fpr,
      tpr: best.tpr,
      status: "below_stable_bar",
    };
  }

  // Lowest FPR wins; ties broken by highest TPR; further ties broken by
  // highest threshold (tighter gate when otherwise equivalent).
  const sorted = [...eligible].sort(
    (a, b) => a.fpr - b.fpr || b.tpr - a.tpr || b.threshold - a.threshold,
  );
  const best = sorted[0]!;
  return {
    threshold: best.threshold,
    fpr: best.fpr,
    tpr: best.tpr,
    status: "meets_stable_bar",
  };
}
