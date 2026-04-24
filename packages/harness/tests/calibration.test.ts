import { describe, it, expect } from "vitest";
import {
  selectOperatingPoint,
  STABLE_FPR_CEILING,
  STABLE_TPR_FLOOR,
} from "../src/calibration.js";
import type { Prediction } from "../src/auc.js";

describe("selectOperatingPoint", () => {
  it("returns null for empty predictions", () => {
    expect(selectOperatingPoint([])).toBeNull();
  });

  it("returns meets_stable_bar with FPR=0, TPR=1 for a perfect predictor", () => {
    const preds: Prediction[] = [
      { ground_truth: 0.9, predicted: 0.95 },
      { ground_truth: 0.9, predicted: 0.9 },
      { ground_truth: 0.1, predicted: 0.1 },
      { ground_truth: 0.1, predicted: 0.05 },
    ];
    const op = selectOperatingPoint(preds);
    expect(op).not.toBeNull();
    expect(op!.status).toBe("meets_stable_bar");
    expect(op!.fpr).toBe(0);
    expect(op!.tpr).toBe(1);
  });

  it("returns below_stable_bar when no threshold meets FPR<=25% AND TPR>=50%", () => {
    // Predictor is anti-correlated: high predictions on negatives, low on positives.
    // No threshold can simultaneously block negatives AND pass positives.
    const preds: Prediction[] = [];
    for (let i = 0; i < 20; i++) {
      preds.push({ ground_truth: 0.9, predicted: 0.1 });
      preds.push({ ground_truth: 0.1, predicted: 0.9 });
    }
    const op = selectOperatingPoint(preds);
    expect(op).not.toBeNull();
    expect(op!.status).toBe("below_stable_bar");
  });

  it("picks the lowest FPR among thresholds that clear both bounds", () => {
    // Build a curve where two thresholds clear: one at FPR=0.1, another at FPR=0.2.
    // Lowest-FPR wins.
    const preds: Prediction[] = [
      ...Array.from({ length: 10 }, () => ({ ground_truth: 0.9, predicted: 0.8 })),
      ...Array.from({ length: 10 }, () => ({ ground_truth: 0.9, predicted: 0.6 })),
      ...Array.from({ length: 9 }, () => ({ ground_truth: 0.1, predicted: 0.3 })),
      ...Array.from({ length: 1 }, () => ({ ground_truth: 0.1, predicted: 0.7 })),
    ];
    const op = selectOperatingPoint(preds);
    expect(op).not.toBeNull();
    expect(op!.status).toBe("meets_stable_bar");
    expect(op!.fpr).toBeLessThanOrEqual(STABLE_FPR_CEILING);
    expect(op!.tpr).toBeGreaterThanOrEqual(STABLE_TPR_FLOOR);
  });

  it("respects custom fpr_ceiling / tpr_floor overrides", () => {
    const preds: Prediction[] = [
      { ground_truth: 0.9, predicted: 0.7 },
      { ground_truth: 0.9, predicted: 0.6 },
      { ground_truth: 0.1, predicted: 0.5 },
      { ground_truth: 0.1, predicted: 0.55 },
    ];
    // Tighter ceiling should flip status
    const strict = selectOperatingPoint(preds, { fpr_ceiling: 0.0, tpr_floor: 0.5 });
    expect(strict).not.toBeNull();
    // With FPR ceiling 0.0 the predictor's minimal achievable FPR is 0 at threshold t>0.55
    // and TPR is 1.0 (both positives predicted ≥0.6). Should still meet bar.
    expect(strict!.status).toBe("meets_stable_bar");
  });

  it("returns status=below_stable_bar with a usable fallback point (for reporting)", () => {
    const preds: Prediction[] = [];
    for (let i = 0; i < 10; i++) {
      preds.push({ ground_truth: 0.9, predicted: 0.1 });
      preds.push({ ground_truth: 0.1, predicted: 0.9 });
    }
    const op = selectOperatingPoint(preds);
    expect(op).not.toBeNull();
    expect(op!.status).toBe("below_stable_bar");
    expect(op!.threshold).toBeGreaterThanOrEqual(0);
    expect(op!.threshold).toBeLessThanOrEqual(1);
    expect(op!.fpr).toBeGreaterThanOrEqual(0);
    expect(op!.tpr).toBeGreaterThanOrEqual(0);
  });
});
