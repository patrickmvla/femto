import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  createSession,
  generateSessionId,
  isoUtcNow,
} from "../src/session.js";
import {
  readState,
  writeStateAtomic,
  sessionDir,
  stateJsonPath,
  listSessionDirs,
} from "../src/state-io.js";
import type { SessionStateT } from "../src/state.js";

function makeFemtoRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "femto-mcp-"));
}

describe("state I/O", () => {
  it("createSession writes a valid initial state.json and returns it", () => {
    const root = makeFemtoRoot();
    const state = createSession({
      pack_id: "multi-tenancy",
      pack_version: "0.2.0",
      plugin_version: "0.1.0",
      femto_root: root,
    });

    expect(state.session_id).toMatch(/^[0-9a-f-]{36}$/i);
    expect(state.phase).toBe("reads_pending");
    expect(state.created_at).toMatch(/Z$/);

    const onDisk = readState(root, state.session_id);
    expect(onDisk).toEqual(state);
  });

  it("writeStateAtomic round-trips state without corruption", () => {
    const root = makeFemtoRoot();
    const state: SessionStateT = {
      session_id: generateSessionId(),
      pack_id: "multi-tenancy",
      pack_version: "0.2.0",
      plugin_version: "0.1.0",
      created_at: isoUtcNow(),
      phase: "probe_active",
      reads_status: {
        schema: { state: "ok", retry_count: 0 },
      },
      coverage: {
        "row-level-security": { turns_so_far: 1, min_required: 2 },
      },
      probe_log: [],
      grader_subagent_dispatched: false,
    };

    writeStateAtomic(root, state);
    const onDisk = readState(root, state.session_id);
    expect(onDisk).toEqual(state);
  });

  it("readState returns null when state.json is missing", () => {
    const root = makeFemtoRoot();
    const result = readState(root, "00000000-0000-0000-0000-000000000000");
    expect(result).toBeNull();
  });

  it("listSessionDirs enumerates session-* subdirectories", () => {
    const root = makeFemtoRoot();
    const a = createSession({
      pack_id: "p1",
      pack_version: "0.1.0",
      plugin_version: "0.1.0",
      femto_root: root,
    });
    const b = createSession({
      pack_id: "p2",
      pack_version: "0.1.0",
      plugin_version: "0.1.0",
      femto_root: root,
    });
    fs.mkdirSync(path.join(root, "not-a-session"));

    const ids = listSessionDirs(root);
    expect(ids.sort()).toEqual([a.session_id, b.session_id].sort());
  });

  it("session directory paths are predictable", () => {
    const root = "/tmp/test-femto-root";
    const sid = "abc-123";
    expect(sessionDir(root, sid)).toBe(`${root}/session-${sid}`);
    expect(stateJsonPath(root, sid)).toBe(`${root}/session-${sid}/state.json`);
  });
});
