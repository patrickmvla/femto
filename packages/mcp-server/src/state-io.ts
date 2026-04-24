import * as fs from "node:fs";
import * as path from "node:path";
import { SessionState, type SessionStateT } from "./state.js";

export function sessionDir(femtoRoot: string, sessionId: string): string {
  return path.join(femtoRoot, `session-${sessionId}`);
}

export function stateJsonPath(femtoRoot: string, sessionId: string): string {
  return path.join(sessionDir(femtoRoot, sessionId), "state.json");
}

export function readState(
  femtoRoot: string,
  sessionId: string,
): SessionStateT | null {
  const p = stateJsonPath(femtoRoot, sessionId);
  let raw: string;
  try {
    raw = fs.readFileSync(p, "utf-8");
  } catch {
    return null;
  }
  const parsed = JSON.parse(raw);
  return SessionState.parse(parsed);
}

export function writeStateAtomic(
  femtoRoot: string,
  state: SessionStateT,
): void {
  const dir = sessionDir(femtoRoot, state.session_id);
  fs.mkdirSync(dir, { recursive: true });
  const final = path.join(dir, "state.json");
  const tmp = path.join(dir, `state.json.tmp-${process.pid}-${Date.now()}`);
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), "utf-8");
  fs.renameSync(tmp, final);
}

export function listSessionDirs(femtoRoot: string): string[] {
  try {
    return fs
      .readdirSync(femtoRoot, { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name.startsWith("session-"))
      .map((e) => e.name.slice("session-".length));
  } catch {
    return [];
  }
}
