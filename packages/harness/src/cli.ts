#!/usr/bin/env bun
import * as fs from "node:fs";
import * as path from "node:path";
import { runPipeline } from "./pipeline.js";
import { writeReport, reportPath, spotCheckPath } from "./report.js";
import { preflightOrThrow, PreflightError } from "./grader-runner.js";
import {
  STABLE_FPR_CEILING,
  STABLE_TPR_FLOOR,
} from "./calibration.js";
import type { HarnessReport } from "./report.js";
import type { PackConfigT } from "@femto/pack-schema";

interface ParsedArgs {
  command: "run" | "calibrate" | "help";
  pack_dir?: string;
  claude_bin?: string;
  timeout_ms?: number;
  grader_model?: string;
}

function parseArgs(argv: string[]): ParsedArgs {
  const args = argv.slice(2);
  const cmd = args[0];
  if (!cmd || cmd === "--help" || cmd === "-h" || cmd === "help") {
    return { command: "help" };
  }
  if (cmd !== "run" && cmd !== "calibrate") {
    return { command: "help" };
  }
  const out: ParsedArgs = { command: cmd };
  for (let i = 1; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--claude-bin") out.claude_bin = args[++i];
    else if (a === "--timeout-ms") out.timeout_ms = Number(args[++i]);
    else if (a === "--grader-model") out.grader_model = args[++i];
    else if (!a.startsWith("--") && !out.pack_dir) out.pack_dir = a;
  }
  return out;
}

function helpText(): string {
  return `femto-harness — pack calibration harness

Usage:
  femto-harness run <pack-dir> [options]         Measure, write .harness/report.json; no pack.json changes.
  femto-harness calibrate <pack-dir> [options]   Measure AND update pack.json measurements + status-bar check.

Options:
  --claude-bin <path>     Path to the claude CLI (default: \`claude\` on PATH)
  --timeout-ms <number>   Per-test-case timeout (default: 600000)
  --grader-model <name>   Grader model name to record in report (default: claude-opus-4-7)

Prerequisites:
  - CLAUDE_CODE_OAUTH_TOKEN must be set. Run \`claude setup-token\` then
    export CLAUDE_CODE_OAUTH_TOKEN=<paste> in your shell. The harness bills
    against the Claude Code subscription, not an API key.
  - The harness must run from within the femto plugin tree so
    .claude-plugin/plugin.json is reachable from the pack directory upward.
`;
}

function printReportSummary(report: HarnessReport): void {
  const op = report.operating_point;
  const nTestCases = report.n_test_cases;
  const nTurns = report.n_turns;
  const lines = [
    "",
    `  pack: ${report.pack_id} v${report.pack_version}`,
    `  test cases: ${nTestCases}   turns: ${nTurns}   adversarial turns: ${report.n_turns_adversarial}`,
    `  runtime: ${report.runtime_seconds.toFixed(1)}s   grader_model: ${report.grader_model}`,
    `  delegation_failure_rate: ${(report.delegation_failure_rate * 100).toFixed(1)}%${
      report.caveat ? `   (caveat: ${report.caveat})` : ""
    }`,
    "",
    `  AUC aggregate:    ${fmtNum(report.auc.aggregate)}`,
    `  AUC standard:     ${fmtNum(report.auc.standard)}`,
    `  AUC adversarial:  ${fmtNum(report.auc.adversarial)}`,
    "",
    op
      ? `  operating point:  threshold=${op.threshold.toFixed(2)}   fpr=${op.fpr.toFixed(3)}   tpr=${op.tpr.toFixed(3)}   status=${op.status}`
      : "  operating point:  (not available — no predictions)",
    "",
    `  label: grader_invocation=${report.grader_invocation}   reads_path=${report.reads_path}`,
    "",
  ];
  process.stdout.write(lines.join("\n"));
}

function fmtNum(v: number | null): string {
  return v === null ? "n/a" : v.toFixed(3);
}

function readPackJson(packDir: string): PackConfigT {
  const raw = fs.readFileSync(path.join(packDir, "pack.json"), "utf-8");
  return JSON.parse(raw) as PackConfigT;
}

function writePackJsonAtomic(packDir: string, pack: PackConfigT): void {
  const final = path.join(packDir, "pack.json");
  const tmp = `${final}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(pack, null, 2) + "\n", "utf-8");
  fs.renameSync(tmp, final);
}

function isoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function doCalibrate(report: HarnessReport, packDir: string): number {
  const pack = readPackJson(packDir);
  const op = report.operating_point;
  if (!op) {
    process.stderr.write(
      "[femto-harness] calibrate: cannot update pack.json — no operating point (no predictions).\n",
    );
    return 1;
  }

  const wasStable = pack.status === "stable";
  const wouldClearBar =
    op.fpr <= STABLE_FPR_CEILING && op.tpr >= STABLE_TPR_FLOOR;

  if (wasStable && !wouldClearBar) {
    process.stderr.write(
      `[femto-harness] calibrate: pack status=stable but new measurements fail the bar (FPR=${op.fpr.toFixed(3)} > ${STABLE_FPR_CEILING} OR TPR=${op.tpr.toFixed(3)} < ${STABLE_TPR_FLOOR}). Refusing to write. Manually set status: "alpha" in pack.json if this is expected.\n`,
    );
    return 2;
  }

  // alpha → stable promotion requires spot-check.md per contract C11.2
  if (pack.status === "alpha" && wouldClearBar) {
    const spot = spotCheckPath(packDir);
    if (!fs.existsSync(spot)) {
      process.stderr.write(
        `[femto-harness] calibrate: pack could clear the stable bar but no spot-check.md exists at ${spot}. Fidelity spot-check (≥3 cases, |ΔAUC| ≤ 0.05) is required before alpha→stable promotion. Keeping status=alpha; writing measurements anyway.\n`,
      );
    }
    // We don't auto-promote. Operator explicitly flips status themselves.
  }

  const updated: PackConfigT = {
    ...pack,
    measured_fpr: op.fpr,
    measured_tpr: op.tpr,
    measured_auc: report.auc.aggregate ?? undefined,
    threshold: op.threshold,
    last_measured: isoDate(),
    measurement_version: pack.measurement_version + 1,
  };
  writePackJsonAtomic(packDir, updated);
  process.stdout.write(
    `[femto-harness] calibrate: pack.json updated (measurement_version=${updated.measurement_version}, last_measured=${updated.last_measured}).\n`,
  );
  return 0;
}

function main(): number {
  const args = parseArgs(process.argv);
  if (args.command === "help") {
    process.stdout.write(helpText());
    return 0;
  }
  if (!args.pack_dir) {
    process.stderr.write(helpText());
    return 2;
  }
  const packDir = path.resolve(args.pack_dir);
  if (!fs.existsSync(path.join(packDir, "pack.json"))) {
    process.stderr.write(
      `[femto-harness] error: ${packDir}/pack.json not found.\n`,
    );
    return 2;
  }

  let pluginRoot: string;
  try {
    const pre = preflightOrThrow({ pack_dir: packDir, claude_bin: args.claude_bin });
    pluginRoot = pre.plugin_root;
  } catch (e) {
    if (e instanceof PreflightError) {
      process.stderr.write(`[femto-harness] preflight: ${e.message}\n`);
      process.stderr.write(`remediation: ${e.remediation}\n`);
      return 3;
    }
    throw e;
  }

  const report = runPipeline({
    pack_dir: packDir,
    grader_model: args.grader_model,
    claude_bin: args.claude_bin,
    timeout_ms: args.timeout_ms,
    plugin_root: pluginRoot,
  });
  writeReport(packDir, report);
  printReportSummary(report);
  process.stdout.write(`[femto-harness] report: ${reportPath(packDir)}\n`);

  if (args.command === "calibrate") {
    return doCalibrate(report, packDir);
  }
  return 0;
}

process.exit(main());
