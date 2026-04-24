import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  HarnessReportZ,
  writeReport,
  readReport,
  reportPath,
  flagCaveatIfNeeded,
  HIGH_DELEGATION_FAILURE_THRESHOLD,
  type HarnessReport,
} from "../src/report.js";

function makePackDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "femto-harness-pack-"));
}

const MINIMAL_REPORT: HarnessReport = {
  pack_id: "multi-tenancy",
  pack_version: "0.1.0",
  measurement_version: 1,
  last_measured: "2026-04-23T20:00:00Z",
  grader_invocation: "harness-delegated",
  reads_path: "synthetic_or_empty",
  grader_model: "claude-opus-4-7",
  runtime_seconds: 42.5,
  n_test_cases: 2,
  n_turns: 5,
  n_turns_adversarial: 3,
  delegation_failure_rate: 0.0,
  auc: { aggregate: 0.82, standard: 0.85, adversarial: 0.75 },
  operating_point: { threshold: 0.65, fpr: 0.18, tpr: 0.62, status: "meets_stable_bar" },
  per_test_case: [
    {
      test_case_id: "rls-force-missing",
      n_turns: 2,
      adversarial: false,
      delegation_outcome: "ok",
      per_turn: [
        { turn_index: 1, ground_truth: 0.35, predicted: 0.4, kcs_touched: ["row-level-security"] },
        { turn_index: 2, ground_truth: 0.9, predicted: 0.85, kcs_touched: ["row-level-security"] },
      ],
    },
  ],
  per_kc_mastery: {
    "row-level-security": { mean_predicted: 0.62, n_turns: 2 },
  },
};

describe("HarnessReportZ", () => {
  it("accepts a well-formed report", () => {
    expect(() => HarnessReportZ.parse(MINIMAL_REPORT)).not.toThrow();
  });

  it("rejects a report with an invalid operating_point.status", () => {
    const bad = {
      ...MINIMAL_REPORT,
      operating_point: { ...MINIMAL_REPORT.operating_point!, status: "other" as const },
    };
    expect(() => HarnessReportZ.parse(bad)).toThrow();
  });

  it("allows null operating_point (when no threshold clears the bar)", () => {
    const report = { ...MINIMAL_REPORT, operating_point: null };
    expect(() => HarnessReportZ.parse(report)).not.toThrow();
  });

  it("allows null AUC triplet entries (single-class case)", () => {
    const report = {
      ...MINIMAL_REPORT,
      auc: { aggregate: null, standard: null, adversarial: null },
    };
    expect(() => HarnessReportZ.parse(report)).not.toThrow();
  });

  it("rejects delegation_failure_rate > 1", () => {
    const bad = { ...MINIMAL_REPORT, delegation_failure_rate: 1.5 };
    expect(() => HarnessReportZ.parse(bad)).toThrow();
  });

  it("requires grader_invocation to be exactly 'harness-delegated'", () => {
    const bad = { ...MINIMAL_REPORT, grader_invocation: "sdk-direct" as const };
    expect(() => HarnessReportZ.parse(bad)).toThrow();
  });
});

describe("flagCaveatIfNeeded", () => {
  it("returns undefined when delegation failure rate is at or below threshold", () => {
    expect(flagCaveatIfNeeded(0)).toBeUndefined();
    expect(flagCaveatIfNeeded(HIGH_DELEGATION_FAILURE_THRESHOLD)).toBeUndefined();
  });

  it("returns 'high_delegation_failure' when rate exceeds threshold", () => {
    expect(flagCaveatIfNeeded(0.25)).toBe("high_delegation_failure");
    expect(flagCaveatIfNeeded(1.0)).toBe("high_delegation_failure");
  });
});

describe("writeReport / readReport", () => {
  it("round-trips a report through .harness/report.json", () => {
    const packDir = makePackDir();
    writeReport(packDir, MINIMAL_REPORT);
    expect(fs.existsSync(reportPath(packDir))).toBe(true);
    const read = readReport(packDir);
    expect(read).toEqual(MINIMAL_REPORT);
  });

  it("readReport returns null when report is missing", () => {
    const packDir = makePackDir();
    expect(readReport(packDir)).toBeNull();
  });

  it("writeReport creates .harness/ if it does not exist", () => {
    const packDir = makePackDir();
    writeReport(packDir, MINIMAL_REPORT);
    expect(fs.existsSync(path.join(packDir, ".harness"))).toBe(true);
  });
});
