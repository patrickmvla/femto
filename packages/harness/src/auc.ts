export interface Prediction {
  ground_truth: number; // [0, 1]
  predicted: number; // [0, 1]
}

export interface RocPoint {
  threshold: number;
  fpr: number;
  tpr: number;
}

export const GROUND_TRUTH_BINARIZATION = 0.5;

function isPositive(groundTruth: number): boolean {
  return groundTruth >= GROUND_TRUTH_BINARIZATION;
}

export function confusionAt(
  predictions: readonly Prediction[],
  threshold: number,
): { tp: number; fp: number; tn: number; fn: number } {
  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;
  for (const { ground_truth, predicted } of predictions) {
    const positive = isPositive(ground_truth);
    const passes = predicted >= threshold;
    if (positive && passes) tp += 1;
    else if (positive && !passes) fn += 1;
    else if (!positive && passes) fp += 1;
    else tn += 1;
  }
  return { tp, fp, tn, fn };
}

export function ratesAt(
  predictions: readonly Prediction[],
  threshold: number,
): { fpr: number; tpr: number } {
  const { tp, fp, tn, fn } = confusionAt(predictions, threshold);
  const fpr = fp + tn === 0 ? 0 : fp / (fp + tn);
  const tpr = tp + fn === 0 ? 0 : tp / (tp + fn);
  return { fpr, tpr };
}

export function rocCurve(
  predictions: readonly Prediction[],
  thresholdStep = 0.01,
): RocPoint[] {
  const points: RocPoint[] = [];
  for (let i = 0; i <= 100; i++) {
    const threshold = i * thresholdStep;
    const { fpr, tpr } = ratesAt(predictions, threshold);
    points.push({ threshold, fpr, tpr });
  }
  return points;
}

export function computeAuc(predictions: readonly Prediction[]): number | null {
  if (predictions.length === 0) return null;
  const hasPositive = predictions.some((p) => isPositive(p.ground_truth));
  const hasNegative = predictions.some((p) => !isPositive(p.ground_truth));
  if (!hasPositive || !hasNegative) return null;

  const curve = rocCurve(predictions);
  // Sort by FPR ascending so trapezoidal integration moves left-to-right in ROC space.
  const sorted = [...curve].sort((a, b) => a.fpr - b.fpr || a.tpr - b.tpr);

  let auc = 0;
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1]!;
    const curr = sorted[i]!;
    const dx = curr.fpr - prev.fpr;
    const avgY = (curr.tpr + prev.tpr) / 2;
    auc += dx * avgY;
  }
  return Math.max(0, Math.min(1, auc));
}
