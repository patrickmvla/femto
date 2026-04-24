import * as path from "node:path";
import type { GraderFrontmatterT } from "@femto/mcp-server";
import { computeAuc, type Prediction } from "./auc.js";
import { selectOperatingPoint } from "./calibration.js";
import {
  flagCaveatIfNeeded,
  harnessDir,
  type AucTriplet,
  type DelegationOutcomeT,
  type HarnessReport,
  type PerTestCaseResult,
  type PerTurnResult,
} from "./report.js";
import { loadPack, type LoadedPack, type LoadedTestCase } from "./loader.js";
import { renderTestCaseProbeLog } from "./transcript.js";
import { runGraderOnce, type GraderRunnerOutput } from "./grader-runner.js";

export interface RunPipelineOptions {
  pack_dir: string;
  grader_model?: string;
  claude_bin?: string;
  timeout_ms?: number;
  plugin_root?: string;
  // Test hook: lets integration tests substitute a deterministic stub.
  grader_impl?: (args: Parameters<typeof runGraderOnce>[0]) => GraderRunnerOutput;
}

type GraderImpl = NonNullable<RunPipelineOptions["grader_impl"]>;

interface TurnExtraction {
  turn_index: number;
  correctness_estimate: number | null;
}

function extractPerTurnPredictions(
  fm: GraderFrontmatterT | undefined,
): TurnExtraction[] {
  if (!fm || !Array.isArray(fm.per_turn)) return [];
  const out: TurnExtraction[] = [];
  for (const entry of fm.per_turn) {
    if (
      typeof entry !== "object" ||
      entry === null ||
      typeof (entry as Record<string, unknown>).turn_index !== "number"
    ) {
      continue;
    }
    const rec = entry as Record<string, unknown>;
    const idx = rec.turn_index as number;
    // Field name per agents/femto-grader/SKILL.md § Output schema: `correctness`
    // (single source of truth for the grader's frontmatter format).
    const est = rec.correctness;
    out.push({
      turn_index: idx,
      correctness_estimate: typeof est === "number" ? est : null,
    });
  }
  return out;
}

function graderTmpPath(packDir: string, testCaseId: string): string {
  return path.join(harnessDir(packDir), "tmp", `${testCaseId}.grader.md`);
}

export function runPipeline(opts: RunPipelineOptions): HarnessReport {
  const loaded: LoadedPack = loadPack(opts.pack_dir);
  const graderModel = opts.grader_model ?? "claude-opus-4-7";
  const graderImpl: GraderImpl = opts.grader_impl ?? runGraderOnce;

  const startedAt = Date.now();

  const perTestCase: PerTestCaseResult[] = [];
  let delegationFailures = 0;
  const aggregate: Prediction[] = [];
  const standard: Prediction[] = [];
  const adversarial: Prediction[] = [];
  const perKcSums: Record<string, { sum: number; n: number }> = {};

  for (const tc of loaded.test_cases) {
    const tcResult = runOneTestCase(
      tc,
      loaded.pack_dir,
      {
        grader_model: graderModel,
        claude_bin: opts.claude_bin,
        timeout_ms: opts.timeout_ms,
        plugin_root: opts.plugin_root,
      },
      graderImpl,
    );
    perTestCase.push(tcResult);

    if (tcResult.delegation_outcome !== "ok") delegationFailures += 1;

    for (const t of tcResult.per_turn) {
      if (t.predicted === null) continue;
      const prediction: Prediction = {
        ground_truth: t.ground_truth,
        predicted: t.predicted,
      };
      aggregate.push(prediction);
      if (tcResult.adversarial) adversarial.push(prediction);
      else standard.push(prediction);

      for (const kc of t.kcs_touched) {
        const bucket = perKcSums[kc] ?? { sum: 0, n: 0 };
        bucket.sum += t.predicted;
        bucket.n += 1;
        perKcSums[kc] = bucket;
      }
    }
  }

  const auc: AucTriplet = {
    aggregate: computeAuc(aggregate),
    standard: computeAuc(standard),
    adversarial: computeAuc(adversarial),
  };

  const operatingPoint = selectOperatingPoint(aggregate);
  const delegationFailureRate =
    loaded.test_cases.length === 0
      ? 0
      : delegationFailures / loaded.test_cases.length;

  const perKcMastery = Object.fromEntries(
    Object.entries(perKcSums).map(([kc, v]) => [
      kc,
      { mean_predicted: v.n === 0 ? null : v.sum / v.n, n_turns: v.n },
    ]),
  );

  const nTurns = aggregate.length;
  const nTurnsAdversarial = adversarial.length;

  const report: HarnessReport = {
    pack_id: loaded.pack.id,
    pack_version: loaded.pack.version,
    measurement_version: loaded.pack.measurement_version + 1,
    last_measured: new Date().toISOString(),
    grader_invocation: "harness-delegated",
    reads_path: "synthetic_or_empty",
    grader_model: graderModel,
    runtime_seconds: (Date.now() - startedAt) / 1000,
    n_test_cases: loaded.test_cases.length,
    n_turns: nTurns,
    n_turns_adversarial: nTurnsAdversarial,
    delegation_failure_rate: delegationFailureRate,
    caveat: flagCaveatIfNeeded(delegationFailureRate),
    auc,
    operating_point: operatingPoint,
    per_test_case: perTestCase,
    per_kc_mastery: perKcMastery,
  };
  return report;
}

function runOneTestCase(
  tc: LoadedTestCase,
  packDir: string,
  runnerOpts: {
    grader_model: string;
    claude_bin?: string;
    timeout_ms?: number;
    plugin_root?: string;
  },
  graderImpl: GraderImpl,
): PerTestCaseResult {
  const { markdown } = renderTestCaseProbeLog(tc.frontmatter);
  const outputPath = graderTmpPath(packDir, tc.frontmatter.id);
  const runnerResult = graderImpl({
    pack_dir: packDir,
    pack_id: tc.frontmatter.pack_id,
    test_case_id: tc.frontmatter.id,
    probe_log_md: markdown,
    output_path: outputPath,
    grader_model: runnerOpts.grader_model,
    claude_bin: runnerOpts.claude_bin,
    timeout_ms: runnerOpts.timeout_ms,
    plugin_root: runnerOpts.plugin_root,
  });

  const turnPredictions =
    runnerResult.delegation_outcome === "ok"
      ? extractPerTurnPredictions(runnerResult.grader_frontmatter)
      : [];
  const predictedByIndex = new Map<number, number | null>();
  for (const tp of turnPredictions) {
    predictedByIndex.set(tp.turn_index, tp.correctness_estimate);
  }

  const perTurn: PerTurnResult[] = tc.frontmatter.turns.map((t) => ({
    turn_index: t.turn_index,
    ground_truth: t.correctness,
    predicted: predictedByIndex.get(t.turn_index) ?? null,
    kcs_touched: t.kcs_touched,
  }));

  return {
    test_case_id: tc.frontmatter.id,
    n_turns: tc.frontmatter.turns.length,
    adversarial: tc.frontmatter.adversarial,
    delegation_outcome: runnerResult.delegation_outcome as DelegationOutcomeT,
    per_turn: perTurn,
  };
}
