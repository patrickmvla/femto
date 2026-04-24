import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { readGraderMd } from "@femto/mcp-server";
import type { GraderFrontmatterT } from "@femto/mcp-server";
import type { DelegationOutcomeT } from "./report.js";

export interface GraderRunnerInput {
  pack_dir: string;
  pack_id: string;
  test_case_id: string;
  probe_log_md: string;
  output_path: string;
  grader_model?: string;
  claude_bin?: string;
  timeout_ms?: number;
  // Pass the plugin root so the spawned `claude -p` can load the
  // femto-grader subagent via `--plugin-dir`. Without this, a headless
  // claude has no `femto-grader` subagent available and main Opus
  // answers inline → delegation_outcome="no_grader_md".
  plugin_root?: string;
}

export interface GraderRunnerOutput {
  delegation_outcome: DelegationOutcomeT;
  grader_frontmatter?: GraderFrontmatterT;
  stderr_tail?: string;
  exit_code?: number;
}

export class PreflightError extends Error {
  constructor(message: string, public readonly remediation: string) {
    super(message);
    this.name = "PreflightError";
  }
}

export interface PreflightResult {
  claude_bin: string;
  plugin_root: string;
}

export function preflightOrThrow(
  opts: { pack_dir: string; claude_bin?: string; cwd?: string } = { pack_dir: "." },
): PreflightResult {
  const token = process.env.CLAUDE_CODE_OAUTH_TOKEN;
  if (!token || token.trim() === "") {
    throw new PreflightError(
      "CLAUDE_CODE_OAUTH_TOKEN is not set",
      "Run `claude setup-token` to generate a subscription-billed OAuth token, then export CLAUDE_CODE_OAUTH_TOKEN=<paste> in this shell. The harness uses the subscription, not an API key.",
    );
  }

  const claudeBin = opts.claude_bin ?? "claude";
  const version = spawnSync(claudeBin, ["--version"], {
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 10_000,
  });
  if (version.status !== 0) {
    throw new PreflightError(
      `\`${claudeBin} --version\` did not exit cleanly (status=${version.status})`,
      "Install the Claude Code CLI (see https://code.claude.com) or pass --claude-bin with an absolute path.",
    );
  }

  // Plugin reachable: walk up from pack_dir looking for .claude-plugin/plugin.json
  const pluginRoot = findPluginRoot(opts.cwd ?? path.dirname(path.resolve(opts.pack_dir)));
  if (!pluginRoot) {
    throw new PreflightError(
      "could not locate .claude-plugin/plugin.json from the pack directory upward",
      "Run the harness from within the femto plugin's working tree (the directory containing .claude-plugin/plugin.json).",
    );
  }

  return { claude_bin: claudeBin, plugin_root: pluginRoot };
}

function findPluginRoot(start: string): string | null {
  let cur = path.resolve(start);
  for (let i = 0; i < 20; i++) {
    const manifest = path.join(cur, ".claude-plugin", "plugin.json");
    if (fs.existsSync(manifest)) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
  return null;
}

const DELEGATION_PROMPT_TEMPLATE = (args: {
  pack_id: string;
  test_case_id: string;
  probe_log_md: string;
  output_path: string;
}): string =>
  `You MUST use the \`femto-grader\` subagent to grade the following probe transcript. ` +
  `Do NOT attempt to answer the grading question yourself — delegate to the subagent.\n\n` +
  `Pack id: ${args.pack_id}\n` +
  `Test case id: ${args.test_case_id}\n` +
  `Pack content is at \`packs/${args.pack_id}/\` in the current working directory.\n\n` +
  `Instruct the femto-grader subagent to read the probe transcript below, load the pack's KC content ` +
  `from \`packs/${args.pack_id}/kcs/*.md\`, score each turn's correctness and each KC's mastery ` +
  `probability per the femto grader methodology, and write a complete \`grader.md\` file ` +
  `(YAML frontmatter with per_turn[] and per_kc_mastery{} plus markdown body) to ` +
  `\`${args.output_path}\`.\n\n` +
  `Probe transcript follows between the fences.\n\n` +
  `\`\`\`probe-log.md\n${args.probe_log_md}\n\`\`\`\n\n` +
  `Confirm the grader.md file was written and return its path.`;

export function runGraderOnce(input: GraderRunnerInput): GraderRunnerOutput {
  // Caller is expected to have run preflightOrThrow already; this function
  // only runs the grader invocation.
  const claudeBin = input.claude_bin ?? "claude";
  const timeoutMs = input.timeout_ms ?? 600_000; // 10 min per test case; tunable

  // Ensure output directory exists so the subagent's Write tool succeeds.
  fs.mkdirSync(path.dirname(input.output_path), { recursive: true });
  // Clean any stale file from a prior run.
  try {
    fs.unlinkSync(input.output_path);
  } catch {
    // absent is fine
  }

  const prompt = DELEGATION_PROMPT_TEMPLATE({
    pack_id: input.pack_id,
    test_case_id: input.test_case_id,
    probe_log_md: input.probe_log_md,
    output_path: input.output_path,
  });

  // --permission-mode acceptEdits: the headless subprocess has no interactive
  // approver, so default permission mode denies every Write. The femto-grader
  // subagent is scoped to `tools: [Read, Write]` and writes exactly one file
  // (grader.md at output_path), so auto-accepting edits is safe here.
  const args = [
    "-p",
    prompt,
    "--output-format",
    "json",
    "--permission-mode",
    "acceptEdits",
  ];
  if (input.plugin_root) {
    args.unshift("--plugin-dir", input.plugin_root);
  }
  const result = spawnSync(claudeBin, args, {
    stdio: ["ignore", "pipe", "pipe"],
    timeout: timeoutMs,
    env: { ...process.env },
  });

  const stderrTail = (result.stderr?.toString() ?? "")
    .split("\n")
    .slice(-20)
    .join("\n");

  // Check if grader.md was produced at the expected path.
  if (!fs.existsSync(input.output_path)) {
    return {
      delegation_outcome: "no_grader_md",
      stderr_tail: stderrTail,
      exit_code: result.status ?? undefined,
    };
  }

  const parsed = readGraderMd(input.output_path);
  if (parsed.state !== "ok") {
    return {
      delegation_outcome: "malformed_grader_md",
      stderr_tail: stderrTail,
      exit_code: result.status ?? undefined,
    };
  }

  return {
    delegation_outcome: "ok",
    grader_frontmatter: parsed.data,
    exit_code: result.status ?? undefined,
  };
}
