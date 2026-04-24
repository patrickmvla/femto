import { describe, it, expect, beforeEach } from "vitest";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const HOOKS_DIR = path.resolve(__dirname, "../../../hooks");
const SESSION_START = path.join(HOOKS_DIR, "session-start.sh");
const SESSION_END = path.join(HOOKS_DIR, "session-end.sh");
const PRE_TOOL_USE = path.join(HOOKS_DIR, "pre-tool-use.sh");

const PACKS_FIXTURE = path.resolve(__dirname, "fixtures/packs");
const FSID = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";

interface Env {
  cwd: string;
  pluginData: string;
  pluginRoot: string;
}

function makeEnv(): Env {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "femto-hook-test-"));
  return {
    cwd: fs.mkdtempSync(path.join(base, "cwd-")),
    pluginData: fs.mkdtempSync(path.join(base, "plugin-data-")),
    pluginRoot: fs.mkdtempSync(path.join(base, "plugin-root-")),
  };
}

function writePack(pluginRoot: string): void {
  const target = path.join(pluginRoot, "packs", "test-pack");
  fs.mkdirSync(target, { recursive: true });
  fs.copyFileSync(
    path.join(PACKS_FIXTURE, "test-pack", "pack.json"),
    path.join(target, "pack.json"),
  );
}

function writeState(cwd: string, phase: string, extras: Record<string, unknown> = {}): void {
  const dir = path.join(cwd, ".femto", `session-${FSID}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "state.json"),
    JSON.stringify({
      session_id: FSID,
      pack_id: "test-pack",
      pack_version: "0.1.0",
      plugin_version: "0.1.0",
      created_at: "2026-04-23T10:00:00Z",
      phase,
      reads_status: {},
      coverage: {},
      probe_log: [],
      grader_subagent_dispatched: phase !== "reads_pending",
      ...extras,
    }),
  );
}

function writeGrader(cwd: string, masteryProb: number | null): void {
  const dir = path.join(cwd, ".femto", `session-${FSID}`);
  fs.mkdirSync(dir, { recursive: true });
  const probLine =
    masteryProb === null
      ? ""
      : `\n    mastery_probability: ${masteryProb}`;
  fs.writeFileSync(
    path.join(dir, "grader.md"),
    `---\nper_kc_mastery:\n  kc-one:${probLine}\n---\nbody\n`,
  );
}

function seedActivePin(pluginData: string, ccId: string): void {
  const dir = path.join(pluginData, "cc-sessions", ccId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "active-femto-session-id"), FSID);
}

const BASH_ABS = "/usr/bin/bash";

function runHook(
  scriptPath: string,
  payload: Record<string, unknown>,
  env: Env,
  extraEnv: Record<string, string> = {},
): { status: number; stderr: string; stdout: string } {
  const res = spawnSync(BASH_ABS, [scriptPath], {
    input: JSON.stringify(payload),
    env: {
      ...process.env,
      CLAUDE_PLUGIN_DATA: env.pluginData,
      CLAUDE_PLUGIN_ROOT: env.pluginRoot,
      ...extraEnv,
    },
    timeout: 15_000,
  });
  return {
    status: res.status ?? -1,
    stderr: res.stderr?.toString() ?? "",
    stdout: res.stdout?.toString() ?? "",
  };
}

describe("session-start.sh", () => {
  it("writes cwd and started under cc-sessions/<cc_session_id>/", () => {
    const env = makeEnv();
    const ccId = "cc-start-1";
    const res = runHook(SESSION_START, { session_id: ccId, cwd: env.cwd }, env);
    expect(res.status).toBe(0);

    const target = path.join(env.pluginData, "cc-sessions", ccId);
    expect(fs.readFileSync(path.join(target, "cwd"), "utf-8").trim()).toBe(
      env.cwd,
    );
    const started = fs
      .readFileSync(path.join(target, "started"), "utf-8")
      .trim();
    expect(started).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  });

  it("fails open (exit 0) when payload is missing fields", () => {
    const env = makeEnv();
    const res = runHook(SESSION_START, {}, env);
    expect(res.status).toBe(0);
  });
});

describe("session-end.sh", () => {
  it("removes the cc-sessions/<cc_session_id>/ directory", () => {
    const env = makeEnv();
    const ccId = "cc-end-1";
    fs.mkdirSync(path.join(env.pluginData, "cc-sessions", ccId), {
      recursive: true,
    });
    const res = runHook(SESSION_END, { session_id: ccId }, env);
    expect(res.status).toBe(0);
    expect(
      fs.existsSync(path.join(env.pluginData, "cc-sessions", ccId)),
    ).toBe(false);
  });

  it("is a no-op when target does not exist", () => {
    const env = makeEnv();
    const res = runHook(SESSION_END, { session_id: "cc-never" }, env);
    expect(res.status).toBe(0);
  });
});

describe("pre-tool-use.sh gate behavior", () => {
  let env: Env;
  const ccId = "cc-pre-1";

  beforeEach(() => {
    env = makeEnv();
    writePack(env.pluginRoot);
  });

  it("passes through (exit 0) when no active-femto-session-id file exists", () => {
    fs.mkdirSync(path.join(env.pluginData, "cc-sessions", ccId), {
      recursive: true,
    });
    const res = runHook(
      PRE_TOOL_USE,
      { session_id: ccId, cwd: env.cwd },
      env,
    );
    expect(res.status).toBe(0);
  });

  it("blocks with non-gate message when grader.md is missing (phase=grader_pending)", () => {
    seedActivePin(env.pluginData, ccId);
    writeState(env.cwd, "grader_pending");
    const res = runHook(
      PRE_TOOL_USE,
      { session_id: ccId, cwd: env.cwd },
      env,
    );
    expect(res.status).toBe(2);
    expect(res.stderr).toContain("session not in gradable state");
    expect(res.stderr).toContain("grader.md absent");
    expect(res.stderr).toContain("/femto:retry-probe");
  });

  it("blocks with gate-failure message when KC mastery is below threshold", () => {
    seedActivePin(env.pluginData, ccId);
    writeState(env.cwd, "graded");
    writeGrader(env.cwd, 0.4);
    const res = runHook(
      PRE_TOOL_USE,
      { session_id: ccId, cwd: env.cwd },
      env,
    );
    expect(res.status).toBe(2);
    expect(res.stderr).toContain("gate not yet satisfied for pack `test-pack`");
    expect(res.stderr).toContain("Required KC `kc-one` measured mastery 0.40");
    expect(res.stderr).toContain("below threshold 0.70");
    expect(res.stderr).toContain(`Per-KC reasoning: .femto/session-${FSID}/grader.md`);
  });

  it("passes through (exit 0) when all required KCs are at/above threshold", () => {
    seedActivePin(env.pluginData, ccId);
    writeState(env.cwd, "graded");
    writeGrader(env.cwd, 0.85);
    const res = runHook(
      PRE_TOOL_USE,
      { session_id: ccId, cwd: env.cwd },
      env,
    );
    expect(res.status).toBe(0);
    expect(res.stderr).toBe("");
  });

  it("blocks when a required KC has no mastery entry in the grader frontmatter", () => {
    seedActivePin(env.pluginData, ccId);
    writeState(env.cwd, "graded");
    writeGrader(env.cwd, null);
    const res = runHook(
      PRE_TOOL_USE,
      { session_id: ccId, cwd: env.cwd },
      env,
    );
    expect(res.status).toBe(2);
    expect(res.stderr).toContain("Required KC `kc-one` missing grader verdict");
  });

  it("blocks when pack.json is missing from plugin root", () => {
    seedActivePin(env.pluginData, ccId);
    writeState(env.cwd, "graded");
    writeGrader(env.cwd, 0.9);
    fs.rmSync(path.join(env.pluginRoot, "packs"), { recursive: true });
    const res = runHook(
      PRE_TOOL_USE,
      { session_id: ccId, cwd: env.cwd },
      env,
    );
    expect(res.status).toBe(2);
    expect(res.stderr).toContain("pack test-pack not found at plugin root");
  });

  it("blocks with 'failed' phase message citing failure_reason", () => {
    seedActivePin(env.pluginData, ccId);
    writeState(env.cwd, "failed", { failure_reason: "probe_idle_timeout" });
    const res = runHook(
      PRE_TOOL_USE,
      { session_id: ccId, cwd: env.cwd },
      env,
    );
    expect(res.status).toBe(2);
    expect(res.stderr).toContain("Session marked failed: probe_idle_timeout");
  });

  it("blocks with 'reads_pending' message when a required read is malformed", () => {
    seedActivePin(env.pluginData, ccId);
    writeState(env.cwd, "reads_pending", {
      reads_status: {
        "the-read": { state: "malformed", retry_count: 2 },
      },
    });
    const res = runHook(
      PRE_TOOL_USE,
      { session_id: ccId, cwd: env.cwd },
      env,
    );
    expect(res.status).toBe(2);
    expect(res.stderr).toContain("Required read `the-read` is missing or malformed");
    expect(res.stderr).toContain("/femto:retry-reads");
  });

  it("blocks with exit 2 when jq dependency is missing on PATH", () => {
    seedActivePin(env.pluginData, ccId);
    writeState(env.cwd, "graded");
    writeGrader(env.cwd, 0.9);
    const emptyPathDir = fs.mkdtempSync(path.join(os.tmpdir(), "femto-empty-path-"));
    // Minimal PATH: only the empty dir (no jq / no python3 / no bash tools).
    const res = runHook(
      PRE_TOOL_USE,
      { session_id: ccId, cwd: env.cwd },
      env,
      { PATH: emptyPathDir },
    );
    expect(res.status).toBe(2);
    expect(res.stderr).toContain("missing dependency");
  });
});
