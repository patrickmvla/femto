import { describe, it, expect } from "vitest";
import {
  computeAuc,
  ratesAt,
  confusionAt,
  rocCurve,
  type Prediction,
} from "../src/auc.js";

describe("confusionAt", () => {
  it("counts TP / FP / TN / FN correctly", () => {
    const preds: Prediction[] = [
      { ground_truth: 0.9, predicted: 0.8 }, // positive, passes → TP
      { ground_truth: 0.9, predicted: 0.4 }, // positive, fails → FN
      { ground_truth: 0.1, predicted: 0.7 }, // negative, passes → FP
      { ground_truth: 0.1, predicted: 0.2 }, // negative, fails → TN
    ];
    expect(confusionAt(preds, 0.5)).toEqual({ tp: 1, fp: 1, tn: 1, fn: 1 });
  });

  it("binarizes ground truth at 0.5 (exactly 0.5 is positive)", () => {
    const preds: Prediction[] = [
      { ground_truth: 0.5, predicted: 0.8 },
      { ground_truth: 0.49, predicted: 0.8 },
    ];
    // 0.5 → positive, 0.49 → negative; both predicted pass at threshold 0.5
    expect(confusionAt(preds, 0.5)).toEqual({ tp: 1, fp: 1, tn: 0, fn: 0 });
  });
});

describe("ratesAt", () => {
  it("returns perfect FPR=0 TPR=1 when predictions perfectly separate classes", () => {
    const preds: Prediction[] = [
      { ground_truth: 0.9, predicted: 0.9 },
      { ground_truth: 0.9, predicted: 0.8 },
      { ground_truth: 0.1, predicted: 0.2 },
      { ground_truth: 0.1, predicted: 0.1 },
    ];
    expect(ratesAt(preds, 0.5)).toEqual({ fpr: 0, tpr: 1 });
  });

  it("returns FPR=1 TPR=1 at threshold 0 (everyone passes)", () => {
    const preds: Prediction[] = [
      { ground_truth: 0.9, predicted: 0.9 },
      { ground_truth: 0.1, predicted: 0.2 },
    ];
    expect(ratesAt(preds, 0)).toEqual({ fpr: 1, tpr: 1 });
  });

  it("returns FPR=0 TPR=0 at threshold above 1 (nobody passes)", () => {
    const preds: Prediction[] = [
      { ground_truth: 0.9, predicted: 0.9 },
      { ground_truth: 0.1, predicted: 0.2 },
    ];
    expect(ratesAt(preds, 1.01)).toEqual({ fpr: 0, tpr: 0 });
  });

  it("returns FPR=0 when no negatives present (division by zero guard)", () => {
    const preds: Prediction[] = [{ ground_truth: 0.9, predicted: 0.5 }];
    expect(ratesAt(preds, 0.5).fpr).toBe(0);
  });
});

describe("rocCurve", () => {
  it("yields 101 points spanning thresholds 0.00 to 1.00 at 0.01 step", () => {
    const preds: Prediction[] = [
      { ground_truth: 0.9, predicted: 0.7 },
      { ground_truth: 0.1, predicted: 0.3 },
    ];
    const curve = rocCurve(preds);
    expect(curve).toHaveLength(101);
    expect(curve[0]!.threshold).toBe(0);
    expect(curve[100]!.threshold).toBeCloseTo(1.0, 10);
  });
});

describe("computeAuc", () => {
  it("returns null when predictions array is empty", () => {
    expect(computeAuc([])).toBeNull();
  });

  it("returns null when all ground-truth is positive (single class)", () => {
    const preds: Prediction[] = [
      { ground_truth: 0.9, predicted: 0.7 },
      { ground_truth: 0.8, predicted: 0.3 },
    ];
    expect(computeAuc(preds)).toBeNull();
  });

  it("returns null when all ground-truth is negative (single class)", () => {
    const preds: Prediction[] = [
      { ground_truth: 0.1, predicted: 0.7 },
      { ground_truth: 0.2, predicted: 0.3 },
    ];
    expect(computeAuc(preds)).toBeNull();
  });

  it("returns 1.0 for a perfectly-separating predictor", () => {
    const preds: Prediction[] = [
      { ground_truth: 0.9, predicted: 0.95 },
      { ground_truth: 0.8, predicted: 0.8 },
      { ground_truth: 0.1, predicted: 0.2 },
      { ground_truth: 0.05, predicted: 0.1 },
    ];
    const auc = computeAuc(preds);
    expect(auc).not.toBeNull();
    expect(auc!).toBeCloseTo(1.0, 5);
  });

  it("returns 0.0 for a perfectly-inverted predictor", () => {
    const preds: Prediction[] = [
      { ground_truth: 0.9, predicted: 0.1 },
      { ground_truth: 0.8, predicted: 0.2 },
      { ground_truth: 0.1, predicted: 0.9 },
      { ground_truth: 0.05, predicted: 0.8 },
    ];
    const auc = computeAuc(preds);
    expect(auc).not.toBeNull();
    expect(auc!).toBeLessThan(0.05);
  });

  it("returns ~0.5 for a random predictor (noise)", () => {
    // Deterministic pseudo-random-ish distribution to avoid flakiness.
    const preds: Prediction[] = [];
    for (let i = 0; i < 200; i++) {
      const gt = (i * 37) % 100 < 50 ? 0.1 : 0.9;
      const pred = ((i * 73 + 13) % 100) / 100;
      preds.push({ ground_truth: gt, predicted: pred });
    }
    const auc = computeAuc(preds);
    expect(auc).not.toBeNull();
    expect(auc!).toBeGreaterThan(0.35);
    expect(auc!).toBeLessThan(0.65);
  });

  it("returns a plausible AUC between 0.6 and 0.9 for a noisy-but-correlated predictor", () => {
    // Heavy overlap: positives predicted in [0.3, 1.0], negatives in [0.0, 0.7].
    const preds: Prediction[] = [];
    for (let i = 0; i < 50; i++) {
      preds.push({ ground_truth: 0.9, predicted: 0.3 + (i % 14) * 0.05 });
      preds.push({ ground_truth: 0.1, predicted: (i % 14) * 0.05 });
    }
    const auc = computeAuc(preds);
    expect(auc).not.toBeNull();
    expect(auc!).toBeGreaterThan(0.6);
    expect(auc!).toBeLessThan(0.9);
  });
});
