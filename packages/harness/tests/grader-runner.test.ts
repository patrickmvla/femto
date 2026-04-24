import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  preflightOrThrow,
  PreflightError,
  runGraderOnce,
} from "../src/grader-runner.js";

function makeWorkspace(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "femto-runner-"));
  // Fake plugin root: pluginRoot/.claude-plugin/plugin.json + pluginRoot/packs/<id>/
  fs.mkdirSync(path.join(root, ".claude-plugin"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".claude-plugin", "plugin.json"),
    '{"name":"femto","version":"0.1.0"}',
  );
  fs.mkdirSync(path.join(root, "packs", "test-pack"), { recursive: true });
  return root;
}

function writeStub(dir: string, name: string, script: string): string {
  const full = path.join(dir, name);
  fs.writeFileSync(full, script, { mode: 0o755 });
  return full;
}

describe("preflightOrThrow", () => {
  const ORIG_TOKEN = process.env.CLAUDE_CODE_OAUTH_TOKEN;

  beforeEach(() => {
    process.env.CLAUDE_CODE_OAUTH_TOKEN = "test-oauth-token";
  });
  afterEach(() => {
    if (ORIG_TOKEN === undefined) delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
    else process.env.CLAUDE_CODE_OAUTH_TOKEN = ORIG_TOKEN;
  });

  it("throws PreflightError when CLAUDE_CODE_OAUTH_TOKEN is unset", () => {
    delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
    const ws = makeWorkspace();
    const packDir = path.join(ws, "packs", "test-pack");
    expect(() => preflightOrThrow({ pack_dir: packDir })).toThrow(PreflightError);
  });

  it("throws PreflightError when the claude binary exits non-zero on --version", () => {
    const ws = makeWorkspace();
    const packDir = path.join(ws, "packs", "test-pack");
    const stub = writeStub(
      ws,
      "claude-fail",
      "#!/usr/bin/env bash\nexit 7\n",
    );
    expect(() =>
      preflightOrThrow({ pack_dir: packDir, claude_bin: stub }),
    ).toThrow(PreflightError);
  });

  it("throws PreflightError when no .claude-plugin/plugin.json is reachable", () => {
    const noPluginDir = fs.mkdtempSync(path.join(os.tmpdir(), "femto-no-plugin-"));
    const packDir = path.join(noPluginDir, "packs", "x");
    fs.mkdirSync(packDir, { recursive: true });
    const stub = writeStub(
      noPluginDir,
      "claude-ok",
      "#!/usr/bin/env bash\necho claude 1.0.0\n",
    );
    expect(() =>
      preflightOrThrow({ pack_dir: packDir, claude_bin: stub }),
    ).toThrow(PreflightError);
  });

  it("succeeds when token set, claude --version works, plugin root reachable", () => {
    const ws = makeWorkspace();
    const packDir = path.join(ws, "packs", "test-pack");
    const stub = writeStub(
      ws,
      "claude-ok",
      "#!/usr/bin/env bash\necho claude 1.0.0\n",
    );
    const result = preflightOrThrow({ pack_dir: packDir, claude_bin: stub });
    expect(result.claude_bin).toBe(stub);
    expect(result.plugin_root).toBe(ws);
  });
});

function validGraderMd(packId = "test-pack"): string {
  return `---
session_id: harness-synthetic
pack_id: ${packId}
pack_version: 0.1.0
graded_at: 2026-04-23T10:00:00Z
grader_model: claude-opus-4-7
per_turn:
  - turn_index: 1
    correctness: 0.5
per_kc_mastery:
  row-level-security:
    mastery_probability: 0.72
---

body.
`;
}

describe("runGraderOnce", () => {
  it("returns delegation_outcome='ok' when stub writes a valid grader.md", () => {
    const ws = makeWorkspace();
    const packDir = path.join(ws, "packs", "test-pack");
    const outputPath = path.join(packDir, ".harness", "tmp", "grader.md");
    // Stub creates a grader.md at $5 (the arg index depends on claude's flags).
    // Our runner calls `claude -p <prompt> --output-format json`. The stub
    // writes to outputPath which we hardcode via env.
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    const stub = writeStub(
      ws,
      "claude-ok",
      `#!/usr/bin/env bash
cat > "${outputPath}" <<'GRADER_EOF'
${validGraderMd("test-pack")}
GRADER_EOF
echo '{"stub":"ok"}'
`,
    );
    const result = runGraderOnce({
      pack_dir: packDir,
      pack_id: "test-pack",
      test_case_id: "tc-1",
      probe_log_md: "# Turn 1\nquestion\nanswer",
      output_path: outputPath,
      claude_bin: stub,
    });
    expect(result.delegation_outcome).toBe("ok");
    expect(result.grader_frontmatter?.pack_id).toBe("test-pack");
  });

  it("returns delegation_outcome='no_grader_md' when stub does not create the file", () => {
    const ws = makeWorkspace();
    const packDir = path.join(ws, "packs", "test-pack");
    const outputPath = path.join(packDir, ".harness", "tmp", "grader.md");
    const stub = writeStub(
      ws,
      "claude-noop",
      `#!/usr/bin/env bash
echo '{"stub":"noop"}'
`,
    );
    const result = runGraderOnce({
      pack_dir: packDir,
      pack_id: "test-pack",
      test_case_id: "tc-2",
      probe_log_md: "probe",
      output_path: outputPath,
      claude_bin: stub,
    });
    expect(result.delegation_outcome).toBe("no_grader_md");
  });

  it("returns delegation_outcome='malformed_grader_md' when file exists but frontmatter is invalid", () => {
    const ws = makeWorkspace();
    const packDir = path.join(ws, "packs", "test-pack");
    const outputPath = path.join(packDir, ".harness", "tmp", "grader.md");
    const stub = writeStub(
      ws,
      "claude-malformed",
      `#!/usr/bin/env bash
mkdir -p "$(dirname "${outputPath}")"
cat > "${outputPath}" <<'GRADER_EOF'
not a proper frontmatter file at all
GRADER_EOF
`,
    );
    const result = runGraderOnce({
      pack_dir: packDir,
      pack_id: "test-pack",
      test_case_id: "tc-3",
      probe_log_md: "probe",
      output_path: outputPath,
      claude_bin: stub,
    });
    expect(result.delegation_outcome).toBe("malformed_grader_md");
  });

  it("deletes a stale grader.md from a previous run before invoking claude", () => {
    const ws = makeWorkspace();
    const packDir = path.join(ws, "packs", "test-pack");
    const outputPath = path.join(packDir, ".harness", "tmp", "grader.md");
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    // Write stale grader.md that WOULD parse as valid, so if the runner
    // didn't delete it, noop-stub would return delegation_outcome="ok" wrongly.
    fs.writeFileSync(outputPath, validGraderMd("test-pack"));
    const noopStub = writeStub(
      ws,
      "claude-noop",
      `#!/usr/bin/env bash
echo noop
`,
    );
    const result = runGraderOnce({
      pack_dir: packDir,
      pack_id: "test-pack",
      test_case_id: "tc-4",
      probe_log_md: "probe",
      output_path: outputPath,
      claude_bin: noopStub,
    });
    expect(result.delegation_outcome).toBe("no_grader_md");
  });
});
