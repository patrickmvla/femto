import * as fs from "node:fs";
import * as path from "node:path";
import { z } from "zod";
import { Slug } from "@femto/pack-schema";

export const GraderInvocation = z.enum(["harness-delegated"]);
export const ReadsPath = z.enum(["synthetic_or_empty", "real"]);

export const OperatingPointStatusZ = z.enum([
  "meets_stable_bar",
  "below_stable_bar",
]);

export const OperatingPointZ = z.object({
  threshold: z.number().min(0).max(1),
  fpr: z.number().min(0).max(1),
  tpr: z.number().min(0).max(1),
  status: OperatingPointStatusZ,
});

export const DelegationOutcome = z.enum([
  "ok",
  "no_grader_md",
  "malformed_grader_md",
]);

export const PerTurnResultZ = z.object({
  turn_index: z.number().int().min(1),
  ground_truth: z.number().min(0).max(1),
  predicted: z.number().min(0).max(1).nullable(),
  kcs_touched: z.array(Slug),
});

export const PerTestCaseResultZ = z.object({
  test_case_id: Slug,
  n_turns: z.number().int().min(0),
  adversarial: z.boolean(),
  delegation_outcome: DelegationOutcome,
  per_turn: z.array(PerTurnResultZ),
});

export const PerKcMasteryZ = z.object({
  mean_predicted: z.number().min(0).max(1).nullable(),
  n_turns: z.number().int().min(0),
});

export const AucTripletZ = z.object({
  aggregate: z.number().min(0).max(1).nullable(),
  standard: z.number().min(0).max(1).nullable(),
  adversarial: z.number().min(0).max(1).nullable(),
});

export const HarnessReportZ = z.object({
  pack_id: Slug,
  pack_version: z.string(),
  measurement_version: z.number().int().min(0),
  last_measured: z.string(),
  grader_invocation: GraderInvocation,
  reads_path: ReadsPath,
  grader_model: z.string(),
  runtime_seconds: z.number().min(0),
  n_test_cases: z.number().int().min(0),
  n_turns: z.number().int().min(0),
  n_turns_adversarial: z.number().int().min(0),
  delegation_failure_rate: z.number().min(0).max(1),
  caveat: z.string().optional(),
  auc: AucTripletZ,
  operating_point: OperatingPointZ.nullable(),
  per_test_case: z.array(PerTestCaseResultZ),
  per_kc_mastery: z.record(Slug, PerKcMasteryZ),
});

export type HarnessReport = z.infer<typeof HarnessReportZ>;
export type PerTestCaseResult = z.infer<typeof PerTestCaseResultZ>;
export type PerTurnResult = z.infer<typeof PerTurnResultZ>;
export type DelegationOutcomeT = z.infer<typeof DelegationOutcome>;
export type AucTriplet = z.infer<typeof AucTripletZ>;

export const HIGH_DELEGATION_FAILURE_THRESHOLD = 0.2;

export function flagCaveatIfNeeded(
  delegationFailureRate: number,
): string | undefined {
  return delegationFailureRate > HIGH_DELEGATION_FAILURE_THRESHOLD
    ? "high_delegation_failure"
    : undefined;
}

export function harnessDir(packDir: string): string {
  return path.join(packDir, ".harness");
}

export function reportPath(packDir: string): string {
  return path.join(harnessDir(packDir), "report.json");
}

export function spotCheckPath(packDir: string): string {
  return path.join(harnessDir(packDir), "spot-check.md");
}

export function writeReport(packDir: string, report: HarnessReport): void {
  HarnessReportZ.parse(report);
  const dir = harnessDir(packDir);
  fs.mkdirSync(dir, { recursive: true });
  const final = reportPath(packDir);
  const tmp = `${final}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(report, null, 2) + "\n", "utf-8");
  fs.renameSync(tmp, final);
}

export function readReport(packDir: string): HarnessReport | null {
  const p = reportPath(packDir);
  let raw: string;
  try {
    raw = fs.readFileSync(p, "utf-8");
  } catch {
    return null;
  }
  return HarnessReportZ.parse(JSON.parse(raw));
}
