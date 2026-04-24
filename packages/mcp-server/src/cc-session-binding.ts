import * as fs from "node:fs";
import * as path from "node:path";

export class BindingViolationError extends Error {
  constructor(
    public readonly femto_session_id: string,
    public readonly pinned_cc_session_id: string,
    public readonly current_cc_session_id: string | null,
  ) {
    super(
      `BindingViolation: femto session ${femto_session_id} was pinned to CC session ${pinned_cc_session_id} but the current CC session resolves to ${
        current_cc_session_id ?? "(none)"
      }. A femto session may only be used from the CC tab that created it.`,
    );
    this.name = "BindingViolationError";
  }
}

export interface PinResult {
  cc_session_id?: string;
  warning?: string;
}

const NO_SESSION_START_WARNING =
  "No CC SessionStart bookkeeping found for this working directory. " +
  "The PreToolUse gate will pass through in this CC tab (femto cannot bind the session). " +
  "This usually means the plugin was installed mid-session; restart Claude Code to enable gating.";

const bindingCache = new Map<string, string>();

function ccSessionsDir(femtoPluginData: string): string {
  return path.join(femtoPluginData, "cc-sessions");
}

export function resolveCurrentCcSessionId(
  femtoPluginData: string,
  cwd: string,
): string | null {
  const dir = ccSessionsDir(femtoPluginData);
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  type Match = { ccId: string; mtimeMs: number };
  const matches: Match[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const cwdFile = path.join(dir, entry.name, "cwd");
    let content: string;
    let mtimeMs: number;
    try {
      content = fs.readFileSync(cwdFile, "utf-8").trim();
      mtimeMs = fs.statSync(cwdFile).mtimeMs;
    } catch {
      continue;
    }
    if (content === cwd) {
      matches.push({ ccId: entry.name, mtimeMs });
    }
  }
  if (matches.length === 0) return null;
  matches.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return matches[0]!.ccId;
}

export function pinCcSessionId(
  femtoPluginData: string,
  cwd: string,
  femtoSessionId: string,
): PinResult {
  const ccId = resolveCurrentCcSessionId(femtoPluginData, cwd);
  if (ccId === null) {
    return { warning: NO_SESSION_START_WARNING };
  }
  const ccDir = path.join(ccSessionsDir(femtoPluginData), ccId);
  const activeFile = path.join(ccDir, "active-femto-session-id");
  fs.mkdirSync(ccDir, { recursive: true });
  fs.writeFileSync(activeFile, femtoSessionId, "utf-8");
  bindingCache.set(femtoSessionId, ccId);
  return { cc_session_id: ccId };
}

export function verifyBinding(
  femtoPluginData: string,
  cwd: string,
  pinnedCcSessionId: string,
  femtoSessionId: string,
): void {
  const cached = bindingCache.get(femtoSessionId);
  if (cached === pinnedCcSessionId) return;
  const current = resolveCurrentCcSessionId(femtoPluginData, cwd);
  if (current !== pinnedCcSessionId) {
    throw new BindingViolationError(
      femtoSessionId,
      pinnedCcSessionId,
      current,
    );
  }
  bindingCache.set(femtoSessionId, pinnedCcSessionId);
}

export function getCachedBinding(femtoSessionId: string): string | undefined {
  return bindingCache.get(femtoSessionId);
}

export function _resetBindingCacheForTests(): void {
  bindingCache.clear();
}

export interface StateBindingFields {
  session_id: string;
  cc_session_id?: string;
}

export interface BindingContext {
  femto_plugin_data?: string;
  cwd?: string;
}

export function verifyStateBinding(
  state: StateBindingFields,
  ctx: BindingContext,
): void {
  if (!ctx.femto_plugin_data) return;
  if (!state.cc_session_id) return;
  const cwd = ctx.cwd ?? process.cwd();
  verifyBinding(
    ctx.femto_plugin_data,
    cwd,
    state.cc_session_id,
    state.session_id,
  );
}
