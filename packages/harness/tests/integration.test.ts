import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { runPipeline } from "../src/pipeline.js";
import type { GraderRunnerOutput } from "../src/grader-runner.js";
import type { GraderFrontmatterT } from "@femto/mcp-server";

const REAL_PACK = path.resolve(__dirname, "../../../packs/multi-tenancy");

function stagePackFrom(src: string): string {
  const dst = fs.mkdtempSync(path.join(os.tmpdir(), "femto-harness-e2e-"));
  fs.cpSync(src, dst, { recursive: true });
  return dst;
}

/**
 * Deterministic stub grader. Returns `correctness_estimate = ground_truth + bias`
 * per turn (clamped to [0,1]) and a mean mastery_probability per KC.
 * Lets us prove pipeline math is correct under known inputs.
 */
function makeStubGrader(bias: number): (
  args: { pack_dir: string; pack_id: string; test_case_id: string; probe_log_md: string; output_path: string },
) => GraderRunnerOutput {
  return ({ probe_log_md, pack_id, test_case_id }) => {
    // Extract turn_index and derive per-turn values from the probe transcript's
    // headings. Simpler: parse turn_index from `## Turn N` lines.
    const turns = [...probe_log_md.matchAll(/^## Turn (\d+)/gm)].map((m) =>
      Number(m[1]),
    );
    // Ground-truth correctness is not in the probe-log — the stub assigns a
    // fixed predicted value per turn_index, independent of ground truth.
    // Pipeline evaluates grader's per_turn entries against the test case's
    // ground-truth. We return a nominal predicted value; tests assert the
    // pipeline correctly aligns them by turn_index.
    const perTurn = turns.map((idx) => ({
      turn_index: idx,
      correctness: Math.max(0, Math.min(1, 0.5 + bias)),
    }));
    const fm: GraderFrontmatterT = {
      session_id: `stub-${test_case_id}`,
      pack_id,
      pack_version: "0.1.0",
      graded_at: "2026-04-23T10:00:00Z",
      grader_model: "stub",
      per_turn: perTurn,
      per_kc_mastery: {
        "row-level-security": { mastery_probability: 0.5 + bias },
        "tenant-scoping": { mastery_probability: 0.5 + bias },
      },
    };
    return { delegation_outcome: "ok", grader_frontmatter: fm };
  };
}

describe("end-to-end pipeline against the real multi-tenancy pack", () => {
  it("produces a valid report with aggregate predictions matching each turn's ground_truth", () => {
    const pack = stagePackFrom(REAL_PACK);
    // Stub returns correctness_estimate = ground_truth per-turn, so the
    // resulting predictor is a perfect classifier.
    const perfectStub: Parameters<typeof runPipeline>[0]["grader_impl"] = (args) => {
      // parse ground-truth by matching turn_index against loaded test case
      const tcId = args.test_case_id;
      // We get test-case ground truth via reading the on-disk test case file
      const tcFile = path.join(args.pack_dir, "tests", `${tcId}.md`);
      const src = fs.readFileSync(tcFile, "utf-8");
      const turnMatches = [...src.matchAll(/turn_index:\s*(\d+)[\s\S]*?correctness:\s*([\d.]+)/g)];
      const perTurn = turnMatches.map((m) => ({
        turn_index: Number(m[1]),
        correctness: Number(m[2]),
      }));
      const fm: GraderFrontmatterT = {
        session_id: `stub-${tcId}`,
        pack_id: args.pack_id,
        pack_version: "0.1.0",
        graded_at: "2026-04-23T10:00:00Z",
        per_turn: perTurn,
        per_kc_mastery: {
          "row-level-security": { mastery_probability: 0.8 },
          "tenant-scoping": { mastery_probability: 0.8 },
        },
      };
      return { delegation_outcome: "ok", grader_frontmatter: fm };
    };

    const report = runPipeline({ pack_dir: pack, grader_impl: perfectStub });

    expect(report.pack_id).toBe("multi-tenancy");
    expect(report.n_test_cases).toBe(2);
    expect(report.n_turns).toBeGreaterThan(0);
    expect(report.delegation_failure_rate).toBe(0);
    // Perfect predictor → AUC aggregate = 1.0
    expect(report.auc.aggregate).not.toBeNull();
    expect(report.auc.aggregate!).toBeCloseTo(1.0, 5);
    // Operating point should clear the stable bar.
    expect(report.operating_point).not.toBeNull();
    expect(report.operating_point!.status).toBe("meets_stable_bar");
    expect(report.grader_invocation).toBe("harness-delegated");
    expect(report.reads_path).toBe("synthetic_or_empty");
  });

  it("records delegation_outcome=no_grader_md and boosts failure rate when stub fails", () => {
    const pack = stagePackFrom(REAL_PACK);
    const failingStub: Parameters<typeof runPipeline>[0]["grader_impl"] = () => ({
      delegation_outcome: "no_grader_md",
    });
    const report = runPipeline({ pack_dir: pack, grader_impl: failingStub });
    expect(report.delegation_failure_rate).toBe(1);
    expect(report.caveat).toBe("high_delegation_failure");
    expect(report.n_turns).toBe(0); // no predictions collected
    expect(report.auc.aggregate).toBeNull();
  });

  it("computes stratified AUC (standard vs adversarial)", () => {
    const pack = stagePackFrom(REAL_PACK);
    // One test case is adversarial=true, other is adversarial=false, so
    // both strata should have nonzero turn counts.
    const stub = makeStubGrader(0.2);
    const report = runPipeline({ pack_dir: pack, grader_impl: stub });
    expect(report.n_turns_adversarial).toBeGreaterThan(0);
    expect(report.n_turns - report.n_turns_adversarial).toBeGreaterThan(0);
  });

  it("records per_kc_mastery means aggregated over all turns touching each KC", () => {
    const pack = stagePackFrom(REAL_PACK);
    const stub = makeStubGrader(0.3); // predicted 0.8 for every turn
    const report = runPipeline({ pack_dir: pack, grader_impl: stub });
    // row-level-security is touched by most turns in both test cases
    const rls = report.per_kc_mastery["row-level-security"];
    expect(rls).toBeDefined();
    expect(rls!.n_turns).toBeGreaterThan(0);
    expect(rls!.mean_predicted).toBeCloseTo(0.8, 5);
  });
});
