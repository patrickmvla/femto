import * as fs from "node:fs";
import * as path from "node:path";
import pino, { type Logger, type DestinationStream } from "pino";
import { sessionDir } from "./state-io.js";

export type EventName =
  | "session.started"
  | "session.ended"
  | "phase.transitioned"
  | "phase.duration"
  | "read.invoked"
  | "read.succeeded"
  | "read.failed"
  | "probe.turn_recorded"
  | "probe.terminated"
  | "grader.invoked"
  | "grader.succeeded"
  | "grader.failed"
  | "hook.gate_checked"
  | "estimate.session_cost";

const STDERR_LIFECYCLE_EVENTS: ReadonlySet<EventName> = new Set<EventName>([
  "session.started",
  "session.ended",
  "phase.transitioned",
  "read.failed",
  "grader.failed",
  "hook.gate_checked",
]);

export interface EventBase {
  event: EventName;
  session_id: string;
  [key: string]: unknown;
}

interface CachedSession {
  fileLogger: Logger;
  fileStream: DestinationStream;
  filePath: string;
}

const sessionCache = new Map<string, CachedSession>();

let stderrFormatter: ((obj: Record<string, unknown>) => void) | null = null;

function ensureStderrFormatter(): (obj: Record<string, unknown>) => void {
  if (stderrFormatter) return stderrFormatter;
  stderrFormatter = (obj: Record<string, unknown>) => {
    const event = obj.event ?? "event";
    const sessionId = obj.session_id ?? "?";
    const shortSession =
      typeof sessionId === "string" ? sessionId.slice(0, 8) : sessionId;
    const time = new Date().toISOString();
    const detailKeys = Object.keys(obj).filter(
      (k) => k !== "event" && k !== "session_id",
    );
    const detail = detailKeys.length
      ? ` ${detailKeys
          .map((k) => `${k}=${JSON.stringify(obj[k])}`)
          .join(" ")}`
      : "";
    process.stderr.write(`[femto ${time} ${shortSession}] ${event}${detail}\n`);
  };
  return stderrFormatter;
}

export function getSessionEventLogger(
  femtoRoot: string,
  sessionId: string,
): Logger {
  const cached = sessionCache.get(sessionId);
  if (cached) return cached.fileLogger;

  const dir = sessionDir(femtoRoot, sessionId);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, "events.jsonl");
  const fileStream = pino.destination({
    dest: filePath,
    append: true,
    sync: true,
  });
  const fileLogger = pino(
    {
      level: "info",
      base: { session_id: sessionId },
      timestamp: pino.stdTimeFunctions.isoTime,
    },
    fileStream,
  );
  const entry: CachedSession = { fileLogger, fileStream, filePath };
  sessionCache.set(sessionId, entry);
  return fileLogger;
}

export function eventsPath(femtoRoot: string, sessionId: string): string {
  return path.join(sessionDir(femtoRoot, sessionId), "events.jsonl");
}

export function logEvent(
  femtoRoot: string,
  event: EventName,
  payload: Record<string, unknown> & { session_id: string },
): void {
  const logger = getSessionEventLogger(femtoRoot, payload.session_id);
  logger.info({ event, ...payload }, event);
  if (STDERR_LIFECYCLE_EVENTS.has(event)) {
    ensureStderrFormatter()({ event, ...payload });
  }
}

export async function flushSessionEvents(sessionId?: string): Promise<void> {
  const targets = sessionId
    ? sessionCache.has(sessionId)
      ? [sessionCache.get(sessionId)!]
      : []
    : [...sessionCache.values()];
  for (const t of targets) {
    await new Promise<void>((resolve) => {
      const stream = t.fileStream as unknown as {
        flushSync?: () => void;
        end?: (cb: () => void) => void;
      };
      if (typeof stream.flushSync === "function") {
        try {
          stream.flushSync();
        } catch {
          // best-effort flush
        }
      }
      resolve();
    });
  }
}

export function closeSessionEvents(sessionId: string): void {
  const entry = sessionCache.get(sessionId);
  if (!entry) return;
  const stream = entry.fileStream as unknown as {
    end?: () => void;
    flushSync?: () => void;
  };
  if (typeof stream.flushSync === "function") {
    try {
      stream.flushSync();
    } catch {
      // best-effort
    }
  }
  if (typeof stream.end === "function") {
    try {
      stream.end();
    } catch {
      // best-effort
    }
  }
  sessionCache.delete(sessionId);
}

export function _resetSessionCacheForTests(): void {
  for (const id of [...sessionCache.keys()]) {
    closeSessionEvents(id);
  }
  sessionCache.clear();
  stderrFormatter = null;
}

// --- Token + cost estimation (per-session, OTel GenAI attribute names) ---

export const TOKENS_PER_BYTE = 0.25; // ≈ 1 token per 4 bytes (English text approximation)

export interface CostOperationEstimate {
  "gen_ai.operation.name": "probe_main_context" | "grader" | "reader";
  "gen_ai.request.model": string;
  "gen_ai.usage.input_tokens": number;
  "gen_ai.usage.output_tokens": number;
}

export interface CostEstimateEvent {
  event: "estimate.session_cost";
  session_id: string;
  estimates: CostOperationEstimate[];
  note: string;
}

function fileBytesIfExists(p: string): number {
  try {
    return fs.statSync(p).size;
  } catch {
    return 0;
  }
}

function bytesToTokens(bytes: number): number {
  return Math.round(bytes * TOKENS_PER_BYTE);
}

export interface EstimateSessionCostInput {
  femto_root: string;
  session_id: string;
  probe_model?: string;
  grader_model?: string;
  reader_model?: string;
  probe_input_bytes?: number; // host-supplied if known
}

export function estimateSessionCost(
  input: EstimateSessionCostInput,
): CostEstimateEvent {
  const dir = sessionDir(input.femto_root, input.session_id);
  const probeLogBytes = fileBytesIfExists(path.join(dir, "probe-log.md"));
  const graderBytes = fileBytesIfExists(path.join(dir, "grader.md"));
  const readsDir = path.join(dir, "reads");
  let readsTotalBytes = 0;
  try {
    for (const entry of fs.readdirSync(readsDir, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith(".md")) {
        readsTotalBytes += fileBytesIfExists(path.join(readsDir, entry.name));
      }
    }
  } catch {
    // no reads directory yet
  }

  const estimates: CostOperationEstimate[] = [
    {
      "gen_ai.operation.name": "probe_main_context",
      "gen_ai.request.model": input.probe_model ?? "claude-opus-4-7",
      "gen_ai.usage.input_tokens": bytesToTokens(input.probe_input_bytes ?? 0),
      "gen_ai.usage.output_tokens": bytesToTokens(probeLogBytes),
    },
    {
      "gen_ai.operation.name": "grader",
      "gen_ai.request.model": input.grader_model ?? "claude-opus-4-7",
      "gen_ai.usage.input_tokens": bytesToTokens(probeLogBytes),
      "gen_ai.usage.output_tokens": bytesToTokens(graderBytes),
    },
    {
      "gen_ai.operation.name": "reader",
      "gen_ai.request.model": input.reader_model ?? "claude-haiku-4-5",
      "gen_ai.usage.input_tokens": 0,
      "gen_ai.usage.output_tokens": bytesToTokens(readsTotalBytes),
    },
  ];

  return {
    event: "estimate.session_cost",
    session_id: input.session_id,
    estimates,
    note: "estimates derived from output sizes; actual billing on Claude Code subscription",
  };
}
