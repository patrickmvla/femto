import { describe, it, expect, beforeEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  reapSessionsSync,
  startReaper,
  clampRetentionDays,
  RETENTION_FLOOR_DAYS,
  RETENTION_CEILING_DAYS,
} from "../src/reaper.js";
import { writeStateAtomic } from "../src/state-io.js";
import type { SessionStateT } from "../src/state.js";

let femtoRoot: string;

beforeEach(() => {
  femtoRoot = fs.mkdtempSync(path.join(os.tmpdir(), "femto-reaper-"));
});

function makeSession(
  sessionId: string,
  createdAt: string,
  partial: Partial<SessionStateT> = {},
): void {
  const state: SessionStateT = {
    session_id: sessionId,
    pack_id: "multi-tenancy",
    pack_version: "0.2.0",
    plugin_version: "0.1.0",
    created_at: createdAt,
    phase: "reads_pending",
    reads_status: {},
    coverage: {},
    probe_log: [],
    grader_subagent_dispatched: false,
    ...partial,
  };
  writeStateAtomic(femtoRoot, state);
}

const UUID_A = "11111111-1111-4111-a111-111111111111";
const UUID_B = "22222222-2222-4222-a222-222222222222";
const UUID_C = "33333333-3333-4333-a333-333333333333";
const UUID_D = "44444444-4444-4444-a444-444444444444";

describe("reaper", () => {
  it("clampRetentionDays enforces floor and ceiling", () => {
    expect(clampRetentionDays(0)).toBe(RETENTION_FLOOR_DAYS);
    expect(clampRetentionDays(-5)).toBe(RETENTION_FLOOR_DAYS);
    expect(clampRetentionDays(NaN)).toBe(RETENTION_FLOOR_DAYS);
    expect(clampRetentionDays(1000)).toBe(RETENTION_CEILING_DAYS);
    expect(clampRetentionDays(15)).toBe(15);
    expect(clampRetentionDays(15.7)).toBe(15);
  });

  it("deletes sessions older than retention; keeps recent ones", () => {
    const now = new Date("2026-04-23T12:00:00Z");
    // 31 days old → expired (default 30 day retention)
    makeSession(UUID_A, "2026-03-23T11:00:00Z");
    // 1 day old → kept
    makeSession(UUID_B, "2026-04-22T12:00:00Z");

    const report = reapSessionsSync({ femto_root: femtoRoot, now, log: () => {} });

    expect(report.scanned).toBe(2);
    expect(report.reaped.map((r) => r.session_id).sort()).toEqual([UUID_A]);
    expect(fs.existsSync(path.join(femtoRoot, `session-${UUID_A}`))).toBe(false);
    expect(fs.existsSync(path.join(femtoRoot, `session-${UUID_B}`))).toBe(true);
  });

  it("reaps sessions with missing state.json", () => {
    fs.mkdirSync(path.join(femtoRoot, `session-${UUID_C}`), { recursive: true });
    const report = reapSessionsSync({
      femto_root: femtoRoot,
      now: new Date(),
      log: () => {},
    });
    expect(report.reaped[0].reason).toBe("missing_state");
    expect(fs.existsSync(path.join(femtoRoot, `session-${UUID_C}`))).toBe(false);
  });

  it("reaps sessions with unparseable created_at", () => {
    const dir = path.join(femtoRoot, `session-${UUID_D}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "state.json"),
      JSON.stringify({ created_at: "not-a-date" }),
    );
    const report = reapSessionsSync({
      femto_root: femtoRoot,
      now: new Date(),
      log: () => {},
    });
    expect(report.reaped[0].reason).toBe("unparseable_created_at");
    expect(fs.existsSync(dir)).toBe(false);
  });

  it("respects custom retention_days", () => {
    const now = new Date("2026-04-23T12:00:00Z");
    // 5 days old
    makeSession(UUID_A, "2026-04-18T12:00:00Z");
    // 2 days old
    makeSession(UUID_B, "2026-04-21T12:00:00Z");

    const report = reapSessionsSync({
      femto_root: femtoRoot,
      retention_days: 3,
      now,
      log: () => {},
    });
    expect(report.reaped.map((r) => r.session_id)).toEqual([UUID_A]);
    expect(fs.existsSync(path.join(femtoRoot, `session-${UUID_B}`))).toBe(true);
  });

  it("clamps retention_days = 0 to floor (1 day)", () => {
    const now = new Date("2026-04-23T12:00:00Z");
    // 12 hours old — would be reaped at 0 retention; kept at 1-day floor
    makeSession(UUID_A, "2026-04-23T00:00:00Z");
    const report = reapSessionsSync({
      femto_root: femtoRoot,
      retention_days: 0,
      now,
      log: () => {},
    });
    expect(report.retention_days).toBe(1);
    expect(report.reaped).toEqual([]);
    expect(fs.existsSync(path.join(femtoRoot, `session-${UUID_A}`))).toBe(true);
  });

  it("returns empty report when femto_root does not exist", () => {
    const report = reapSessionsSync({
      femto_root: path.join(femtoRoot, "nonexistent"),
      log: () => {},
    });
    expect(report.scanned).toBe(0);
    expect(report.reaped).toEqual([]);
  });

  it("startReaper resolves asynchronously without blocking", async () => {
    const now = new Date("2026-04-23T12:00:00Z");
    makeSession(UUID_A, "2026-03-01T00:00:00Z");
    const promise = startReaper({ femto_root: femtoRoot, now, log: () => {} });
    // Synchronous code after start: directory still present
    expect(fs.existsSync(path.join(femtoRoot, `session-${UUID_A}`))).toBe(true);
    const report = await promise;
    expect(report.reaped).toHaveLength(1);
    expect(fs.existsSync(path.join(femtoRoot, `session-${UUID_A}`))).toBe(false);
  });
});

describe("reaper cc-sessions sweep", () => {
  let pluginData: string;
  beforeEach(() => {
    pluginData = fs.mkdtempSync(path.join(os.tmpdir(), "femto-reaper-pd-"));
  });

  function writeCcSession(
    ccId: string,
    startedIso: string | null,
  ): string {
    const dir = path.join(pluginData, "cc-sessions", ccId);
    fs.mkdirSync(dir, { recursive: true });
    if (startedIso !== null) {
      fs.writeFileSync(path.join(dir, "started"), startedIso);
    }
    return dir;
  }

  it("is a no-op when femto_plugin_data is not provided", () => {
    writeCcSession("cc-old", "2026-03-01T00:00:00Z");
    const report = reapSessionsSync({
      femto_root: femtoRoot,
      now: new Date("2026-04-23T12:00:00Z"),
      log: () => {},
    });
    expect(report.cc_sessions_scanned).toBe(0);
    expect(report.cc_sessions_reaped).toEqual([]);
  });

  it("is a no-op when cc-sessions directory does not exist", () => {
    const report = reapSessionsSync({
      femto_root: femtoRoot,
      femto_plugin_data: pluginData,
      now: new Date("2026-04-23T12:00:00Z"),
      log: () => {},
    });
    expect(report.cc_sessions_scanned).toBe(0);
  });

  it("reaps cc-sessions older than retention_days; keeps recent", () => {
    const now = new Date("2026-04-23T12:00:00Z");
    const oldDir = writeCcSession("cc-expired", "2026-03-01T00:00:00Z");
    const freshDir = writeCcSession("cc-fresh", "2026-04-22T00:00:00Z");

    const report = reapSessionsSync({
      femto_root: femtoRoot,
      femto_plugin_data: pluginData,
      now,
      log: () => {},
    });

    expect(report.cc_sessions_scanned).toBe(2);
    expect(report.cc_sessions_reaped.map((r) => r.cc_session_id)).toEqual([
      "cc-expired",
    ]);
    expect(fs.existsSync(oldDir)).toBe(false);
    expect(fs.existsSync(freshDir)).toBe(true);
  });

  it("reaps cc-sessions with missing started file", () => {
    const dir = writeCcSession("cc-no-started", null);
    const report = reapSessionsSync({
      femto_root: femtoRoot,
      femto_plugin_data: pluginData,
      now: new Date(),
      log: () => {},
    });
    expect(report.cc_sessions_reaped[0]!.reason).toBe("missing_started");
    expect(fs.existsSync(dir)).toBe(false);
  });

  it("reaps cc-sessions with unparseable started timestamp", () => {
    const dir = writeCcSession("cc-bad-started", "not-a-date");
    const report = reapSessionsSync({
      femto_root: femtoRoot,
      femto_plugin_data: pluginData,
      now: new Date(),
      log: () => {},
    });
    expect(report.cc_sessions_reaped[0]!.reason).toBe("unparseable_started");
    expect(fs.existsSync(dir)).toBe(false);
  });

  it("respects retention_days for cc-sessions sweep", () => {
    const now = new Date("2026-04-23T12:00:00Z");
    const fiveDays = writeCcSession("cc-5d", "2026-04-18T12:00:00Z");
    const twoDays = writeCcSession("cc-2d", "2026-04-21T12:00:00Z");
    const report = reapSessionsSync({
      femto_root: femtoRoot,
      femto_plugin_data: pluginData,
      retention_days: 3,
      now,
      log: () => {},
    });
    expect(report.cc_sessions_reaped.map((r) => r.cc_session_id)).toEqual([
      "cc-5d",
    ]);
    expect(fs.existsSync(fiveDays)).toBe(false);
    expect(fs.existsSync(twoDays)).toBe(true);
  });
});
