import * as fs from "node:fs";
import * as path from "node:path";
import { listSessionDirs, sessionDir, stateJsonPath } from "./state-io.js";

export const DEFAULT_RETENTION_DAYS = 30;
export const RETENTION_FLOOR_DAYS = 1;
export const RETENTION_CEILING_DAYS = 365;

export interface ReaperOptions {
  femto_root: string;
  retention_days?: number;
  now?: Date;
  log?: (msg: string) => void;
  femto_plugin_data?: string;
}

export interface ReapedEntry {
  session_id: string;
  reason: "expired" | "missing_state" | "unparseable_created_at";
  age_ms?: number;
}

export interface ReapedCcSession {
  cc_session_id: string;
  reason: "expired" | "missing_started" | "unparseable_started";
  age_ms?: number;
}

export interface ReaperReport {
  scanned: number;
  reaped: ReapedEntry[];
  failed: { session_id: string; error: string }[];
  retention_days: number;
  cc_sessions_scanned: number;
  cc_sessions_reaped: ReapedCcSession[];
  cc_sessions_failed: { cc_session_id: string; error: string }[];
}

function clampRetention(days: number): number {
  if (!Number.isFinite(days) || days < RETENTION_FLOOR_DAYS) {
    return RETENTION_FLOOR_DAYS;
  }
  if (days > RETENTION_CEILING_DAYS) return RETENTION_CEILING_DAYS;
  return Math.floor(days);
}

function parseStartedTimestamp(startedFilePath: string): number | null {
  let raw: string;
  try {
    raw = fs.readFileSync(startedFilePath, "utf-8").trim();
  } catch {
    return null;
  }
  if (raw === "") return null;
  const ts = Date.parse(raw);
  return Number.isNaN(ts) ? null : ts;
}

function parseCreatedAt(stateFilePath: string): number | null {
  let raw: string;
  try {
    raw = fs.readFileSync(stateFilePath, "utf-8");
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    typeof (parsed as { created_at?: unknown }).created_at !== "string"
  ) {
    return null;
  }
  const ts = Date.parse((parsed as { created_at: string }).created_at);
  return Number.isNaN(ts) ? null : ts;
}

export function reapSessionsSync(opts: ReaperOptions): ReaperReport {
  const retentionDays = clampRetention(
    opts.retention_days ?? DEFAULT_RETENTION_DAYS,
  );
  const now = (opts.now ?? new Date()).getTime();
  const cutoffMs = retentionDays * 24 * 60 * 60 * 1000;
  const log = opts.log ?? ((m: string) => process.stderr.write(`${m}\n`));

  const report: ReaperReport = {
    scanned: 0,
    reaped: [],
    failed: [],
    retention_days: retentionDays,
    cc_sessions_scanned: 0,
    cc_sessions_reaped: [],
    cc_sessions_failed: [],
  };

  const ids = listSessionDirs(opts.femto_root);
  report.scanned = ids.length;

  for (const sessionId of ids) {
    const dir = sessionDir(opts.femto_root, sessionId);
    const stateFilePath = stateJsonPath(opts.femto_root, sessionId);
    const createdAtMs = parseCreatedAt(stateFilePath);

    let shouldReap = false;
    let reason: ReapedEntry["reason"] = "expired";
    let age: number | undefined;

    if (createdAtMs === null) {
      if (!fs.existsSync(stateFilePath)) {
        shouldReap = true;
        reason = "missing_state";
      } else {
        shouldReap = true;
        reason = "unparseable_created_at";
      }
    } else {
      age = now - createdAtMs;
      if (age > cutoffMs) {
        shouldReap = true;
        reason = "expired";
      }
    }

    if (!shouldReap) continue;

    try {
      fs.rmSync(dir, { recursive: true, force: true });
      report.reaped.push({ session_id: sessionId, reason, age_ms: age });
      log(
        `[femto reaper] reaped session ${sessionId} (${reason}${age !== undefined ? `, age=${Math.floor(age / 86_400_000)}d` : ""}) at ${dir}`,
      );
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      report.failed.push({ session_id: sessionId, error: errMsg });
      log(`[femto reaper] FAILED to reap ${sessionId}: ${errMsg}`);
    }
  }

  sweepCcSessions(opts.femto_plugin_data, now, cutoffMs, log, report);

  return report;
}

function sweepCcSessions(
  pluginData: string | undefined,
  now: number,
  cutoffMs: number,
  log: (msg: string) => void,
  report: ReaperReport,
): void {
  if (!pluginData) return;
  const dir = path.join(pluginData, "cc-sessions");
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    report.cc_sessions_scanned += 1;
    const ccDir = path.join(dir, entry.name);
    const startedFile = path.join(ccDir, "started");
    const startedMs = parseStartedTimestamp(startedFile);

    let shouldReap = false;
    let reason: ReapedCcSession["reason"] = "expired";
    let age: number | undefined;

    if (startedMs === null) {
      if (!fs.existsSync(startedFile)) {
        shouldReap = true;
        reason = "missing_started";
      } else {
        shouldReap = true;
        reason = "unparseable_started";
      }
    } else {
      age = now - startedMs;
      if (age > cutoffMs) {
        shouldReap = true;
        reason = "expired";
      }
    }

    if (!shouldReap) continue;

    try {
      fs.rmSync(ccDir, { recursive: true, force: true });
      report.cc_sessions_reaped.push({
        cc_session_id: entry.name,
        reason,
        age_ms: age,
      });
      log(
        `[femto reaper] reaped cc-session ${entry.name} (${reason}${age !== undefined ? `, age=${Math.floor(age / 86_400_000)}d` : ""}) at ${ccDir}`,
      );
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      report.cc_sessions_failed.push({
        cc_session_id: entry.name,
        error: errMsg,
      });
      log(`[femto reaper] FAILED to reap cc-session ${entry.name}: ${errMsg}`);
    }
  }
}

export function startReaper(opts: ReaperOptions): Promise<ReaperReport> {
  return new Promise((resolve) => {
    setImmediate(() => {
      try {
        resolve(reapSessionsSync(opts));
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        const log = opts.log ?? ((m: string) => process.stderr.write(`${m}\n`));
        log(`[femto reaper] swept aborted: ${errMsg}`);
        resolve({
          scanned: 0,
          reaped: [],
          failed: [{ session_id: "<sweep>", error: errMsg }],
          retention_days: clampRetention(
            opts.retention_days ?? DEFAULT_RETENTION_DAYS,
          ),
          cc_sessions_scanned: 0,
          cc_sessions_reaped: [],
          cc_sessions_failed: [],
        });
      }
    });
  });
}

export function clampRetentionDays(days: number): number {
  return clampRetention(days);
}
