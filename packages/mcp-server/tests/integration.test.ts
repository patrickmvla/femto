import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";

const PACKS_ROOT = path.join(__dirname, "fixtures", "packs");
const MAIN_TS = path.join(__dirname, "..", "src", "main.ts");
const TEST_PORT_BASE = 48900;

const isBunRuntime = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
const itBun = isBunRuntime ? it : it.skip;

let femtoRoot: string;
let proc: ChildProcess | null = null;
let nextPort = TEST_PORT_BASE;

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: number | string;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

beforeEach(() => {
  femtoRoot = fs.mkdtempSync(path.join(os.tmpdir(), "femto-int-"));
});

afterEach(async () => {
  if (proc) {
    proc.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        if (proc && !proc.killed) proc.kill("SIGKILL");
        resolve();
      }, 1500);
      proc!.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
    proc = null;
  }
});

interface StartedServer {
  port: number;
  send: (req: object) => Promise<JsonRpcResponse>;
  proc: ChildProcess;
}

async function startServerAndHandshake(): Promise<StartedServer> {
  const port = nextPort;
  nextPort += 10;

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    FEMTO_ROOT: femtoRoot,
    FEMTO_PACKS_ROOT: PACKS_ROOT,
    FEMTO_SOLO_DEV_PORT: String(port),
    FEMTO_SESSION_RETENTION_DAYS: "30",
    FEMTO_PROBE_IDLE_TIMEOUT_MINUTES: "60",
    FEMTO_PLUGIN_VERSION: "0.1.0-test",
  };

  const child = spawn("bun", ["run", MAIN_TS], {
    env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  proc = child;

  // Buffered stdout line reader for JSON-RPC frames.
  let stdoutBuf = "";
  const pending = new Map<
    number | string,
    (resp: JsonRpcResponse) => void
  >();
  child.stdout!.on("data", (chunk: Buffer) => {
    stdoutBuf += chunk.toString("utf-8");
    let idx: number;
    while ((idx = stdoutBuf.indexOf("\n")) !== -1) {
      const line = stdoutBuf.slice(0, idx).trim();
      stdoutBuf = stdoutBuf.slice(idx + 1);
      if (!line) continue;
      try {
        const parsed = JSON.parse(line) as JsonRpcResponse;
        if (parsed.id !== undefined) {
          const cb = pending.get(parsed.id);
          if (cb) {
            pending.delete(parsed.id);
            cb(parsed);
          }
        }
      } catch {
        // ignore non-JSON stdout (the contract forbids it but be tolerant)
      }
    }
  });

  // stderr goes to a buffer; surface only if a test fails.
  let stderrBuf = "";
  child.stderr!.on("data", (chunk: Buffer) => {
    stderrBuf += chunk.toString("utf-8");
  });

  child.on("exit", (code) => {
    if (code !== 0 && code !== null) {
      // Print stderr on unexpected exit to aid debugging.
      // eslint-disable-next-line no-console
      console.error(`[integration test] subprocess exited ${code}\n${stderrBuf}`);
    }
  });

  let nextId = 1;
  const send = (req: object): Promise<JsonRpcResponse> => {
    const id = nextId++;
    const envelope = { jsonrpc: "2.0" as const, id, ...req };
    return new Promise<JsonRpcResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(
          new Error(
            `request id=${id} timed out after 5s; method=${(req as { method?: string }).method}; stderr so far:\n${stderrBuf.slice(0, 800)}`,
          ),
        );
      }, 5000);
      pending.set(id, (resp) => {
        clearTimeout(timer);
        resolve(resp);
      });
      child.stdin!.write(JSON.stringify(envelope) + "\n");
    });
  };

  // Initialize
  const init = await send({
    method: "initialize",
    params: {
      protocolVersion: "2024-11-05",
      capabilities: { tools: {} },
      clientInfo: { name: "femto-integration-test", version: "0.1.0" },
    },
  });
  if (init.error) {
    throw new Error(`initialize failed: ${JSON.stringify(init.error)}`);
  }

  // Send initialized notification (no response expected).
  child.stdin!.write(
    JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) +
      "\n",
  );

  return { port, send, proc: child };
}

async function waitForHttp(port: number): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/sessions`);
      if (res.ok) return;
    } catch {
      // not yet listening
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`HTTP server on ${port} never became ready`);
}

function unwrapStructured(resp: JsonRpcResponse): Record<string, unknown> {
  if (resp.error) throw new Error(`tool error: ${JSON.stringify(resp.error)}`);
  const result = resp.result as {
    structuredContent?: Record<string, unknown>;
    content?: Array<{ type: string; text?: string }>;
  };
  if (result.structuredContent) return result.structuredContent;
  const text = result.content?.[0]?.text;
  if (text) return JSON.parse(text) as Record<string, unknown>;
  throw new Error(`tool response had no structured content: ${JSON.stringify(resp)}`);
}

describe("integration: startFemtoServer end-to-end (Bun runtime)", () => {
  itBun("registers all six tools via tools/list", async () => {
    const { send } = await startServerAndHandshake();
    const resp = await send({ method: "tools/list" });
    expect(resp.error).toBeUndefined();
    const tools = (resp.result as { tools: Array<{ name: string }> }).tools;
    expect(tools.map((t) => t.name).sort()).toEqual([
      "femto_advance_probe",
      "femto_end_session",
      "femto_get_session_status",
      "femto_record_probe_turn",
      "femto_request_grading",
      "femto_start_session",
    ]);
  });

  itBun("HTTP server is reachable on the configured port and writes per-session port file", async () => {
    const { port, send } = await startServerAndHandshake();
    await waitForHttp(port);

    // Empty state: /api/sessions returns []
    let res = await fetch(`http://127.0.0.1:${port}/api/sessions`);
    let body = (await res.json()) as { sessions: unknown[] };
    expect(body.sessions).toEqual([]);

    // Start a session via the MCP protocol.
    const startResp = await send({
      method: "tools/call",
      params: {
        name: "femto_start_session",
        arguments: {
          pack_id: "multi-tenancy",
          problem_context: "tenant X sees tenant Y rows",
        },
      },
    });
    const start = unwrapStructured(startResp) as {
      session_id: string;
      required_reads: Array<{ id: string }>;
    };
    expect(start.session_id).toMatch(/^[0-9a-f-]{36}$/i);

    // Per-session port file is written next to state.json.
    const portFile = path.join(femtoRoot, `session-${start.session_id}`, "solo-dev-port");
    expect(fs.existsSync(portFile)).toBe(true);
    expect(fs.readFileSync(portFile, "utf-8").trim()).toBe(String(port));

    // events.jsonl includes session.started.
    const eventsPath = path.join(femtoRoot, `session-${start.session_id}`, "events.jsonl");
    // Allow a moment for the async pino write to flush, even though we use sync mode.
    await new Promise((r) => setTimeout(r, 100));
    expect(fs.existsSync(eventsPath)).toBe(true);
    const events = fs
      .readFileSync(eventsPath, "utf-8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l));
    expect(events.some((e) => e.event === "session.started")).toBe(true);

    // /api/sessions now lists the session.
    res = await fetch(`http://127.0.0.1:${port}/api/sessions`);
    body = (await res.json()) as { sessions: Array<{ session_id: string }> };
    expect(body.sessions[0].session_id).toBe(start.session_id);

    // /api/session/current detail matches.
    res = await fetch(`http://127.0.0.1:${port}/api/session/current`);
    const current = (await res.json()) as {
      session: { session_id: string };
      detail: { state: { session_id: string }; events: Array<{ event: string }> };
    };
    expect(current.session.session_id).toBe(start.session_id);
    expect(current.detail.state.session_id).toBe(start.session_id);
    expect(current.detail.events.some((e) => e.event === "session.started")).toBe(true);
  });

  // SDK constraint: McpServer's high-level registerTool API wraps thrown
  // McpErrors into CallToolResult.isError=true with the message as content,
  // rather than emitting JSON-RPC error frames with the custom code. The
  // [[mcp-tool-interface-six-tools-snake-case-zod]] vault decision specified
  // JSON-RPC error codes -32001/-32002/-32003. This is a known divergence
  // between the contract and the SDK; flagged in state.md. The error message
  // text still surfaces the SessionNotFoundError name + reason for UX, so the
  // skill body can string-match if it needs to.
  itBun("surfaces SessionNotFoundError as isError result with the session id", async () => {
    const { send } = await startServerAndHandshake();
    const resp = await send({
      method: "tools/call",
      params: {
        name: "femto_get_session_status",
        arguments: { session_id: "00000000-0000-0000-0000-000000000000" },
      },
    });
    expect(resp.error).toBeUndefined();
    const result = resp.result as {
      isError?: boolean;
      content: Array<{ type: string; text: string }>;
    };
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("session not found");
    expect(result.content[0].text).toContain("00000000-0000-0000-0000-000000000000");
  });

  itBun("surfaces ReadValidationFailedError as isError when advance_probe runs before reads exist", async () => {
    const { send } = await startServerAndHandshake();
    const startResp = await send({
      method: "tools/call",
      params: {
        name: "femto_start_session",
        arguments: { pack_id: "multi-tenancy", problem_context: "no reads written" },
      },
    });
    const start = unwrapStructured(startResp) as { session_id: string };

    const advanceResp = await send({
      method: "tools/call",
      params: {
        name: "femto_advance_probe",
        arguments: { session_id: start.session_id },
      },
    });
    expect(advanceResp.error).toBeUndefined();
    const result = advanceResp.result as {
      isError?: boolean;
      content: Array<{ type: string; text: string }>;
    };
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("required reads not yet validated");
    expect(result.content[0].text).toContain("schema");
    expect(result.content[0].text).toContain("rls-policies");
  });

  itBun("walks the full happy-path through all six tools end-to-end via stdio MCP", async () => {
    const { port, send } = await startServerAndHandshake();
    await waitForHttp(port);

    // 1. start_session
    const start = unwrapStructured(
      await send({
        method: "tools/call",
        params: {
          name: "femto_start_session",
          arguments: { pack_id: "multi-tenancy", problem_context: "Test" },
        },
      }),
    ) as { session_id: string };

    // 2. simulate reads (host would dispatch femto-reader subagents)
    const readsDir = path.join(femtoRoot, `session-${start.session_id}`, "reads");
    fs.mkdirSync(readsDir, { recursive: true });
    fs.writeFileSync(
      path.join(readsDir, "schema.md"),
      "# Tables\n\n- `users` ([db/schema.sql](db/schema.sql:12)).\n",
    );
    fs.writeFileSync(
      path.join(readsDir, "rls-policies.md"),
      "# Policies\n\n- USING ([db/policies.sql](db/policies.sql:5))\n",
    );

    // 3. record two probe turns to terminate the probe
    for (let i = 0; i < 2; i++) {
      const turn = unwrapStructured(
        await send({
          method: "tools/call",
          params: {
            name: "femto_record_probe_turn",
            arguments: {
              session_id: start.session_id,
              question: `Q${i + 1}`,
              engineer_response: `A${i + 1}`,
              kcs_touched: ["row-level-security"],
            },
          },
        }),
      ) as { ack: boolean; terminated_now: boolean };
      expect(turn.ack).toBe(true);
      if (i === 1) expect(turn.terminated_now).toBe(true);
    }

    // 4. request_grading
    const grading = unwrapStructured(
      await send({
        method: "tools/call",
        params: {
          name: "femto_request_grading",
          arguments: { session_id: start.session_id },
        },
      }),
    ) as { subagent_name: string; output_path: string };
    expect(grading.subagent_name).toBe("femto-grader");

    // 5. simulate grader writing grader.md
    fs.writeFileSync(
      grading.output_path,
      `---\nsession_id: ${start.session_id}\npack_id: multi-tenancy\npack_version: 0.2.0\nplugin_version: 0.1.0-test\ngraded_at: 2026-04-23T12:00:00Z\ngrader_model: claude-opus-4-7\nper_kc_mastery:\n  row-level-security:\n    mastery_probability: 0.85\n    contributing_turns: [1, 2]\n---\n\n# Per-KC reasoning\n\nstub.\n`,
    );

    // 6. end_session → graded
    const end = unwrapStructured(
      await send({
        method: "tools/call",
        params: {
          name: "femto_end_session",
          arguments: { session_id: start.session_id },
        },
      }),
    ) as { ack: boolean };
    expect(end.ack).toBe(true);

    // Verify final state via HTTP — phase=graded, allowed_to_emit=true.
    const res = await fetch(`http://127.0.0.1:${port}/api/session/current`);
    const current = (await res.json()) as {
      session: { phase: string; allowed_to_emit: boolean };
      detail: { events: Array<{ event: string }> };
    };
    expect(current.session.phase).toBe("graded");
    expect(current.session.allowed_to_emit).toBe(true);
    expect(current.detail.events.some((e) => e.event === "session.ended")).toBe(true);
    expect(
      current.detail.events.some((e) => e.event === "estimate.session_cost"),
    ).toBe(true);
  });
});
