import { describe, it, expect, beforeEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { startSession } from "../src/tools/start-session.js";
import { getSessionStatus } from "../src/tools/get-session-status.js";
import { endSession } from "../src/tools/end-session.js";
import { readState } from "../src/state-io.js";
import {
  BindingViolationError,
  _resetBindingCacheForTests,
} from "../src/cc-session-binding.js";

const PACKS_ROOT = path.join(__dirname, "fixtures", "packs");
const PLUGIN_VERSION = "0.1.0";
const PACK_ID = "multi-tenancy";
const PROBLEM = "a harmless context string";

function makeFemtoRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "femto-binding-"));
}

function makePluginData(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "femto-plugin-data-"));
}

function seedCcSession(
  pluginData: string,
  ccId: string,
  cwd: string,
  mtimeMs?: number,
): void {
  const dir = path.join(pluginData, "cc-sessions", ccId);
  fs.mkdirSync(dir, { recursive: true });
  const cwdFile = path.join(dir, "cwd");
  fs.writeFileSync(cwdFile, cwd, "utf-8");
  if (mtimeMs !== undefined) {
    const t = new Date(mtimeMs);
    fs.utimesSync(cwdFile, t, t);
  }
}

beforeEach(() => {
  _resetBindingCacheForTests();
});

describe("tool-level cc_session_id binding", () => {
  it("start-session persists cc_session_id when SessionStart bookkeeping exists", () => {
    const femtoRoot = makeFemtoRoot();
    const pluginData = makePluginData();
    const cwd = "/project/tab-A";
    seedCcSession(pluginData, "cc-A", cwd);

    const out = startSession(
      { pack_id: PACK_ID, problem_context: PROBLEM },
      {
        packs_root: PACKS_ROOT,
        femto_root: femtoRoot,
        plugin_version: PLUGIN_VERSION,
        femto_plugin_data: pluginData,
        cwd,
      },
    );

    const state = readState(femtoRoot, out.session_id);
    expect(state!.cc_session_id).toBe("cc-A");
    expect(state!.binding_warning).toBeUndefined();
    const activeFile = path.join(
      pluginData,
      "cc-sessions",
      "cc-A",
      "active-femto-session-id",
    );
    expect(fs.readFileSync(activeFile, "utf-8")).toBe(out.session_id);
  });

  it("start-session records binding_warning when no SessionStart bookkeeping exists", () => {
    const femtoRoot = makeFemtoRoot();
    const pluginData = makePluginData();

    const out = startSession(
      { pack_id: PACK_ID, problem_context: PROBLEM },
      {
        packs_root: PACKS_ROOT,
        femto_root: femtoRoot,
        plugin_version: PLUGIN_VERSION,
        femto_plugin_data: pluginData,
        cwd: "/project/orphan",
      },
    );

    const state = readState(femtoRoot, out.session_id);
    expect(state!.cc_session_id).toBeUndefined();
    expect(state!.binding_warning).toBeDefined();
  });

  it("parallel-tab simulation: mtime tiebreak picks newest tab", () => {
    const femtoRoot = makeFemtoRoot();
    const pluginData = makePluginData();
    const cwd = "/project/parallel";
    seedCcSession(pluginData, "cc-older", cwd, 1_700_000_000_000);
    seedCcSession(pluginData, "cc-newer", cwd, 1_800_000_000_000);

    const out = startSession(
      { pack_id: PACK_ID, problem_context: PROBLEM },
      {
        packs_root: PACKS_ROOT,
        femto_root: femtoRoot,
        plugin_version: PLUGIN_VERSION,
        femto_plugin_data: pluginData,
        cwd,
      },
    );
    const state = readState(femtoRoot, out.session_id);
    expect(state!.cc_session_id).toBe("cc-newer");
  });

  it("verify throws BindingViolationError on tool call after parallel-tab takeover", () => {
    const femtoRoot = makeFemtoRoot();
    const pluginData = makePluginData();
    const cwd = "/project/hijack";
    seedCcSession(pluginData, "cc-original", cwd, 1_700_000_000_000);

    const out = startSession(
      { pack_id: PACK_ID, problem_context: PROBLEM },
      {
        packs_root: PACKS_ROOT,
        femto_root: femtoRoot,
        plugin_version: PLUGIN_VERSION,
        femto_plugin_data: pluginData,
        cwd,
      },
    );

    _resetBindingCacheForTests();
    seedCcSession(pluginData, "cc-hijack", cwd, 1_800_000_000_000);

    expect(() =>
      getSessionStatus(
        { session_id: out.session_id },
        {
          packs_root: PACKS_ROOT,
          femto_root: femtoRoot,
          femto_plugin_data: pluginData,
          cwd,
        },
      ),
    ).toThrow(BindingViolationError);
  });

  it("verify is a no-op when femto_plugin_data is not provided (fail-open when plugin not installed)", () => {
    const femtoRoot = makeFemtoRoot();
    const pluginData = makePluginData();
    const cwd = "/project/no-plugin";
    seedCcSession(pluginData, "cc-original", cwd);

    const out = startSession(
      { pack_id: PACK_ID, problem_context: PROBLEM },
      {
        packs_root: PACKS_ROOT,
        femto_root: femtoRoot,
        plugin_version: PLUGIN_VERSION,
        femto_plugin_data: pluginData,
        cwd,
      },
    );

    // Subsequent tool call without femto_plugin_data should not verify.
    expect(() =>
      getSessionStatus(
        { session_id: out.session_id },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot },
      ),
    ).not.toThrow();
  });

  it("verify is a no-op when state has no cc_session_id (pin failed at start)", () => {
    const femtoRoot = makeFemtoRoot();
    const pluginData = makePluginData();

    // No SessionStart bookkeeping → pin fails, binding_warning recorded, cc_session_id undefined.
    const out = startSession(
      { pack_id: PACK_ID, problem_context: PROBLEM },
      {
        packs_root: PACKS_ROOT,
        femto_root: femtoRoot,
        plugin_version: PLUGIN_VERSION,
        femto_plugin_data: pluginData,
        cwd: "/project/no-start-bookkeeping",
      },
    );

    // Even with a plugin_data provided on verify, missing cc_session_id → skip.
    expect(() =>
      getSessionStatus(
        { session_id: out.session_id },
        {
          packs_root: PACKS_ROOT,
          femto_root: femtoRoot,
          femto_plugin_data: pluginData,
          cwd: "/project/no-start-bookkeeping",
        },
      ),
    ).not.toThrow();
  });

  it("end-session propagates BindingViolationError when binding is violated", () => {
    const femtoRoot = makeFemtoRoot();
    const pluginData = makePluginData();
    const cwd = "/project/end";
    seedCcSession(pluginData, "cc-original-end", cwd, 1_700_000_000_000);

    const out = startSession(
      { pack_id: PACK_ID, problem_context: PROBLEM },
      {
        packs_root: PACKS_ROOT,
        femto_root: femtoRoot,
        plugin_version: PLUGIN_VERSION,
        femto_plugin_data: pluginData,
        cwd,
      },
    );

    _resetBindingCacheForTests();
    seedCcSession(pluginData, "cc-hijack-end", cwd, 1_800_000_000_000);

    expect(() =>
      endSession(
        { session_id: out.session_id },
        { femto_root: femtoRoot, femto_plugin_data: pluginData, cwd },
      ),
    ).toThrow(BindingViolationError);
  });
});
