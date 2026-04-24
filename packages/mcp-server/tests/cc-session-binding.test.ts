import { describe, it, expect, beforeEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  resolveCurrentCcSessionId,
  pinCcSessionId,
  verifyBinding,
  BindingViolationError,
  getCachedBinding,
  _resetBindingCacheForTests,
} from "../src/cc-session-binding.js";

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

describe("cc-session-binding", () => {
  beforeEach(() => {
    _resetBindingCacheForTests();
  });

  it("resolveCurrentCcSessionId returns null when plugin data dir does not exist", () => {
    const pluginData = path.join(os.tmpdir(), "femto-nonexistent-" + Date.now());
    expect(resolveCurrentCcSessionId(pluginData, "/some/cwd")).toBeNull();
  });

  it("resolveCurrentCcSessionId returns null when no cc-session matches cwd", () => {
    const pluginData = makePluginData();
    seedCcSession(pluginData, "cc-A", "/other/cwd");
    expect(resolveCurrentCcSessionId(pluginData, "/project/x")).toBeNull();
  });

  it("resolveCurrentCcSessionId returns the matching cc_session_id for a single match", () => {
    const pluginData = makePluginData();
    seedCcSession(pluginData, "cc-A", "/project/x");
    seedCcSession(pluginData, "cc-B", "/other/cwd");
    expect(resolveCurrentCcSessionId(pluginData, "/project/x")).toBe("cc-A");
  });

  it("resolveCurrentCcSessionId picks newest by mtime on tie", () => {
    const pluginData = makePluginData();
    const cwd = "/project/parallel";
    seedCcSession(pluginData, "cc-older", cwd, 1_700_000_000_000);
    seedCcSession(pluginData, "cc-newer", cwd, 1_800_000_000_000);
    expect(resolveCurrentCcSessionId(pluginData, cwd)).toBe("cc-newer");
  });

  it("pinCcSessionId writes active-femto-session-id and returns binding", () => {
    const pluginData = makePluginData();
    const cwd = "/project/pin";
    seedCcSession(pluginData, "cc-pin-1", cwd);

    const result = pinCcSessionId(pluginData, cwd, "femto-xyz");
    expect(result.cc_session_id).toBe("cc-pin-1");
    expect(result.warning).toBeUndefined();

    const activeFile = path.join(
      pluginData,
      "cc-sessions",
      "cc-pin-1",
      "active-femto-session-id",
    );
    expect(fs.readFileSync(activeFile, "utf-8")).toBe("femto-xyz");
    expect(getCachedBinding("femto-xyz")).toBe("cc-pin-1");
  });

  it("pinCcSessionId returns warning when no matching cc-session exists", () => {
    const pluginData = makePluginData();
    const result = pinCcSessionId(pluginData, "/project/orphan", "femto-none");
    expect(result.cc_session_id).toBeUndefined();
    expect(result.warning).toBeDefined();
    expect(result.warning).toContain("No CC SessionStart bookkeeping");
    expect(getCachedBinding("femto-none")).toBeUndefined();
  });

  it("verifyBinding returns without error when pinned matches current resolve", () => {
    const pluginData = makePluginData();
    const cwd = "/project/verify-ok";
    seedCcSession(pluginData, "cc-ok", cwd);
    pinCcSessionId(pluginData, cwd, "femto-ok");
    expect(() =>
      verifyBinding(pluginData, cwd, "cc-ok", "femto-ok"),
    ).not.toThrow();
  });

  it("verifyBinding throws BindingViolationError when resolve differs from pinned (parallel-tab swap)", () => {
    const pluginData = makePluginData();
    const cwd = "/project/parallel";
    seedCcSession(pluginData, "cc-original", cwd, 1_700_000_000_000);
    pinCcSessionId(pluginData, cwd, "femto-tab");
    _resetBindingCacheForTests();
    seedCcSession(pluginData, "cc-hijack", cwd, 1_800_000_000_000);

    let thrown: unknown;
    try {
      verifyBinding(pluginData, cwd, "cc-original", "femto-tab");
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(BindingViolationError);
    const err = thrown as BindingViolationError;
    expect(err.pinned_cc_session_id).toBe("cc-original");
    expect(err.current_cc_session_id).toBe("cc-hijack");
  });

  it("verifyBinding short-circuits via cache without re-resolving from disk", () => {
    const pluginData = makePluginData();
    const cwd = "/project/cache";
    seedCcSession(pluginData, "cc-cache-1", cwd);
    pinCcSessionId(pluginData, cwd, "femto-cache");
    fs.rmSync(path.join(pluginData, "cc-sessions"), { recursive: true });
    expect(() =>
      verifyBinding(pluginData, cwd, "cc-cache-1", "femto-cache"),
    ).not.toThrow();
  });

  it("verifyBinding throws BindingViolationError when no cc-session present and no cache", () => {
    const pluginData = makePluginData();
    expect(() =>
      verifyBinding(pluginData, "/nothing", "cc-missing", "femto-missing"),
    ).toThrow(BindingViolationError);
  });
});
