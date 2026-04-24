#!/usr/bin/env bun
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { McpError } from "@modelcontextprotocol/sdk/types.js";
import { Slug } from "@femto/pack-schema";
import { resolveFemtoRoot } from "./session.js";
import { resolvePackRoots } from "./packs.js";
import { startSession } from "./tools/start-session.js";
import {
  getSessionStatus,
  SessionNotFoundError,
} from "./tools/get-session-status.js";
import {
  advanceProbe,
  ReadValidationFailedError,
} from "./tools/advance-probe.js";
import {
  recordProbeTurn,
  InvalidKcTouchedError,
} from "./tools/record-probe-turn.js";
import { requestGrading, PhaseMismatchError } from "./tools/request-grading.js";
import { endSession } from "./tools/end-session.js";
import { startReaper } from "./reaper.js";
import { BindingViolationError } from "./cc-session-binding.js";
import {
  logEvent,
  closeSessionEvents,
  estimateSessionCost,
} from "./events.js";
import {
  startHttpServer,
  writeSessionPortFile,
  type RunningHttpServer,
} from "./solo-dev/server.js";

// Per [[mcp-tool-interface-six-tools-snake-case-zod]] error code table.
// JSON-RPC reserved server-error range is -32000 to -32099. The vault
// decision adopts the Python SDK convention for cross-implementation
// familiarity, even though the TS SDK's ErrorCode enum overloads -32001
// for RequestTimeout — the SDK enum is for built-in protocol notices, not
// a constraint on application server error codes.
const FEMTO_ERROR_CODES = {
  SESSION_NOT_FOUND: -32001,
  PHASE_MISMATCH: -32002,
  READ_VALIDATION_FAILED: -32003,
} as const;

const PLUGIN_VERSION = process.env.FEMTO_PLUGIN_VERSION ?? "0.1.0";

function readUserConfig(): {
  solo_dev_port: number;
  session_retention_days: number;
  probe_idle_timeout_minutes: number;
} {
  const port = Number(process.env.FEMTO_SOLO_DEV_PORT ?? 4789);
  const retention = Number(process.env.FEMTO_SESSION_RETENTION_DAYS ?? 30);
  const idle = Number(process.env.FEMTO_PROBE_IDLE_TIMEOUT_MINUTES ?? 60);
  return {
    solo_dev_port: Number.isFinite(port) ? port : 4789,
    session_retention_days: Number.isFinite(retention) ? retention : 30,
    probe_idle_timeout_minutes: Number.isFinite(idle) ? idle : 60,
  };
}

function jsonContent(payload: unknown) {
  return {
    content: [
      { type: "text" as const, text: JSON.stringify(payload, null, 2) },
    ],
    structuredContent: payload as Record<string, unknown>,
  };
}

function mapToolError(err: unknown): McpError {
  if (err instanceof SessionNotFoundError) {
    return new McpError(FEMTO_ERROR_CODES.SESSION_NOT_FOUND, err.message);
  }
  if (err instanceof PhaseMismatchError) {
    return new McpError(FEMTO_ERROR_CODES.PHASE_MISMATCH, err.message);
  }
  if (err instanceof ReadValidationFailedError) {
    return new McpError(
      FEMTO_ERROR_CODES.READ_VALIDATION_FAILED,
      err.message,
      { missing: err.missing, malformed: err.malformed },
    );
  }
  if (err instanceof InvalidKcTouchedError) {
    return new McpError(-32602, err.message);
  }
  if (err instanceof BindingViolationError) {
    return new McpError(-32603, err.message);
  }
  if (err instanceof Error) {
    return new McpError(-32603, err.message);
  }
  return new McpError(-32603, String(err));
}

export interface FemtoServerOptions {
  femto_root?: string;
  /** New: ordered pack roots (shipped then org-local). Takes precedence over packs_root when present. */
  pack_roots?: string[];
  /** @deprecated Single-root legacy form; normalized into pack_roots internally. */
  packs_root?: string;
  plugin_version?: string;
  index_html?: unknown;
  femto_plugin_data?: string;
  cwd?: string;
}

export async function startFemtoServer(opts: FemtoServerOptions = {}): Promise<{
  shutdown: () => Promise<void>;
  http: RunningHttpServer | null;
}> {
  const femtoRoot = opts.femto_root ?? resolveFemtoRoot();
  const packsRoots: string[] = opts.pack_roots
    ?? (opts.packs_root ? [opts.packs_root] : resolvePackRoots({ cwd: opts.cwd }));
  const pluginVersion = opts.plugin_version ?? PLUGIN_VERSION;
  const cfg = readUserConfig();
  const femtoPluginData = opts.femto_plugin_data ?? process.env.FEMTO_PLUGIN_DATA;
  const cwd = opts.cwd ?? process.cwd();

  // Reaper runs async; doesn't block startup.
  void startReaper({
    femto_root: femtoRoot,
    retention_days: cfg.session_retention_days,
    femto_plugin_data: femtoPluginData,
  });

  let http: RunningHttpServer | null = null;
  try {
    http = await startHttpServer({
      femto_root: femtoRoot,
      pack_roots: packsRoots,
      retention_days: cfg.session_retention_days,
      configured_port: cfg.solo_dev_port,
      index_html: opts.index_html,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`[femto] HTTP server unavailable: ${msg}\n`);
  }

  const mcp = new McpServer(
    { name: "femto", version: pluginVersion },
    { capabilities: { tools: {} } },
  );

  const SessionIdInput = { session_id: z.string().uuid() };

  mcp.registerTool(
    "femto_start_session",
    {
      description:
        "Begin a femto session. Returns a session_id and the pack's required + optional reads.",
      inputSchema: {
        pack_id: Slug,
        problem_context: z.string().min(1),
      },
    },
    async (input) => {
      try {
        const out = startSession(input, {
          pack_roots: packsRoots,
          femto_root: femtoRoot,
          plugin_version: pluginVersion,
          femto_plugin_data: femtoPluginData,
          cwd,
        });
        if (http) writeSessionPortFile(femtoRoot, out.session_id, http.port);
        logEvent(femtoRoot, "session.started", {
          session_id: out.session_id,
          pack_id: input.pack_id,
          plugin_version: pluginVersion,
          started_at: new Date().toISOString(),
        });
        return jsonContent(out);
      } catch (err) {
        throw mapToolError(err);
      }
    },
  );

  mcp.registerTool(
    "femto_get_session_status",
    {
      description:
        "Return the session's current phase, reads_status, probe coverage, grader_status, and allowed_to_emit gate decision.",
      inputSchema: SessionIdInput,
    },
    async (input) => {
      try {
        const out = getSessionStatus(input, {
          pack_roots: packsRoots,
          femto_root: femtoRoot,
          femto_plugin_data: femtoPluginData,
          cwd,
        });
        return jsonContent(out);
      } catch (err) {
        throw mapToolError(err);
      }
    },
  );

  mcp.registerTool(
    "femto_advance_probe",
    {
      description:
        "Drive the Socratic probe loop. Returns terminated, current_kc, kc_content, probe_history_for_kc, coverage. Throws -32003 if required reads aren't satisfied.",
      inputSchema: SessionIdInput,
    },
    async (input) => {
      try {
        const out = advanceProbe(input, {
          pack_roots: packsRoots,
          femto_root: femtoRoot,
          femto_plugin_data: femtoPluginData,
          cwd,
        });
        return jsonContent(out);
      } catch (err) {
        throw mapToolError(err);
      }
    },
  );

  mcp.registerTool(
    "femto_record_probe_turn",
    {
      description:
        "Append one probe turn (question + engineer_response + kcs_touched). Updates coverage in state.json and renders probe-log.md.",
      inputSchema: {
        session_id: z.string().uuid(),
        question: z.string(),
        engineer_response: z.string(),
        kcs_touched: z.array(Slug).min(1),
      },
    },
    async (input) => {
      try {
        const out = recordProbeTurn(input, {
          pack_roots: packsRoots,
          femto_root: femtoRoot,
          femto_plugin_data: femtoPluginData,
          cwd,
        });
        logEvent(femtoRoot, "probe.turn_recorded", {
          session_id: input.session_id,
          turn_index: Object.keys(out.coverage_updated).length,
          kcs_touched: input.kcs_touched,
        });
        if (out.terminated_now) {
          logEvent(femtoRoot, "probe.terminated", {
            session_id: input.session_id,
            coverage: out.coverage_updated,
          });
        }
        return jsonContent(out);
      } catch (err) {
        throw mapToolError(err);
      }
    },
  );

  mcp.registerTool(
    "femto_request_grading",
    {
      description:
        "Probe terminated → returns the femto-grader subagent dispatch spec and transitions phase to grader_pending. Throws -32002 if probe isn't terminated yet.",
      inputSchema: SessionIdInput,
    },
    async (input) => {
      try {
        const out = requestGrading(input, {
          pack_roots: packsRoots,
          femto_root: femtoRoot,
          femto_plugin_data: femtoPluginData,
          cwd,
        });
        logEvent(femtoRoot, "grader.invoked", {
          session_id: input.session_id,
          attempt: 1,
        });
        return jsonContent(out);
      } catch (err) {
        throw mapToolError(err);
      }
    },
  );

  mcp.registerTool(
    "femto_end_session",
    {
      description:
        "Terminate the session: marks state graded if grader.md parses, otherwise failed with reason.",
      inputSchema: SessionIdInput,
    },
    async (input) => {
      try {
        const out = endSession(input, {
          femto_root: femtoRoot,
          femto_plugin_data: femtoPluginData,
          cwd,
        });
        try {
          const cost = estimateSessionCost({
            femto_root: femtoRoot,
            session_id: input.session_id,
          });
          logEvent(femtoRoot, "estimate.session_cost", { ...cost });
        } catch {
          // best-effort cost estimate
        }
        logEvent(femtoRoot, "session.ended", {
          session_id: input.session_id,
          ended_at: new Date().toISOString(),
        });
        closeSessionEvents(input.session_id);
        return jsonContent(out);
      } catch (err) {
        throw mapToolError(err);
      }
    },
  );

  const transport = new StdioServerTransport();
  await mcp.connect(transport);
  process.stderr.write(
    `[femto] MCP server connected on stdio (plugin v${pluginVersion})\n`,
  );

  let shuttingDown = false;
  const shutdown = async (): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    process.stderr.write("[femto] shutting down…\n");
    try {
      await mcp.close();
    } catch {
      // best-effort
    }
    if (http) {
      try {
        await http.shutdown();
      } catch {
        // best-effort
      }
    }
  };

  process.once("SIGTERM", () => {
    void shutdown().then(() => process.exit(0));
  });
  process.once("SIGINT", () => {
    void shutdown().then(() => process.exit(0));
  });

  return { shutdown, http };
}

const isMain =
  typeof process !== "undefined" &&
  process.argv[1] &&
  (import.meta.url === `file://${process.argv[1]}` ||
    import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/")));

if (isMain) {
  startFemtoServer().catch((err) => {
    process.stderr.write(
      `[femto] fatal: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exit(1);
  });
}
