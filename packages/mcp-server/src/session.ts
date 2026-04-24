import * as crypto from "node:crypto";
import * as path from "node:path";
import { writeStateAtomic } from "./state-io.js";
import type { SessionStateT } from "./state.js";

export function resolveFemtoRoot(): string {
  return process.env.FEMTO_ROOT ?? path.join(process.cwd(), ".femto");
}

export function generateSessionId(): string {
  return crypto.randomUUID();
}

export function isoUtcNow(): string {
  return new Date().toISOString();
}

export function clampToNotFuture(
  iso: string,
  now: Date = new Date(),
  log: (msg: string) => void = (m) => process.stderr.write(`${m}\n`),
): string {
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return now.toISOString();
  if (ts > now.getTime()) {
    log(
      `[femto session] created_at ${iso} is in the future; clamping to now (${now.toISOString()})`,
    );
    return now.toISOString();
  }
  return iso;
}

export interface CreateSessionOptions {
  pack_id: string;
  pack_version: string;
  plugin_version: string;
  femto_root?: string;
}

export function createSession(opts: CreateSessionOptions): SessionStateT {
  const sessionId = generateSessionId();
  const state: SessionStateT = {
    session_id: sessionId,
    pack_id: opts.pack_id,
    pack_version: opts.pack_version,
    plugin_version: opts.plugin_version,
    created_at: isoUtcNow(),
    phase: "reads_pending",
    reads_status: {},
    coverage: {},
    probe_log: [],
    grader_subagent_dispatched: false,
  };
  writeStateAtomic(opts.femto_root ?? resolveFemtoRoot(), state);
  return state;
}
