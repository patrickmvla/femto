import * as fs from "node:fs";
import * as path from "node:path";
import { sessionDir } from "../state-io.js";
import { createRouteHandlers, type RouteContext } from "./handler.js";

export const DEFAULT_SOLO_DEV_PORT = 4789;
export const PORT_FALLBACK_RANGE = 10;
export const PORT_FLOOR = 1024;
export const PORT_CEILING = 65535;

export interface StartHttpServerOptions extends RouteContext {
  configured_port?: number;
  log?: (msg: string) => void;
  // Optional pre-resolved HTML asset for the /me route. Production servers
  // pass the result of `import indexHtml from "./solo-dev/index.html"`.
  // When omitted, the route returns a "dashboard not bundled" placeholder.
  index_html?: unknown;
}

export interface RunningHttpServer {
  port: number;
  shutdown: () => Promise<void>;
}

interface BunServerLike {
  port: number;
  stop: (closeActiveConnections?: boolean) => void | Promise<void>;
}

declare const Bun:
  | {
      serve: (opts: Record<string, unknown>) => BunServerLike;
    }
  | undefined;

function clampConfiguredPort(p: number): number {
  if (!Number.isFinite(p)) return DEFAULT_SOLO_DEV_PORT;
  if (p < PORT_FLOOR) return PORT_FLOOR;
  if (p > PORT_CEILING) return PORT_CEILING;
  return Math.floor(p);
}

function isAddressInUse(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const code = (err as { code?: string }).code;
  const message = (err as { message?: string }).message ?? "";
  return code === "EADDRINUSE" || /EADDRINUSE|in use|address already/i.test(message);
}

function placeholderIndex(): Response {
  return new Response(
    "<!doctype html><meta charset=utf-8><title>femto solo-dev</title>" +
      "<body style=\"font-family:system-ui;background:#0a0a0a;color:#e0e0e0;padding:2rem\">" +
      "<h1>solo-dev dashboard not bundled</h1>" +
      "<p>The HTML index was not registered with this server. " +
      "Pass <code>index_html</code> via <code>startHttpServer</code> when launching from a build.</p>",
    { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
  );
}

export async function startHttpServer(
  opts: StartHttpServerOptions,
): Promise<RunningHttpServer> {
  if (typeof Bun === "undefined") {
    throw new Error(
      "startHttpServer requires the Bun runtime (Bun.serve is unavailable).",
    );
  }
  const log = opts.log ?? ((m: string) => process.stderr.write(`${m}\n`));
  const configured = clampConfiguredPort(
    opts.configured_port ?? DEFAULT_SOLO_DEV_PORT,
  );
  const handlers = createRouteHandlers(opts);

  const routes: Record<string, unknown> = {
    "/me": opts.index_html ?? (() => placeholderIndex()),
    "/api/session/current": handlers.apiSessionCurrent,
    "/api/sessions": handlers.apiSessions,
    "/api/sessions/:session_id": handlers.apiSessionDetail,
    "/api/mastery-trend/:pack_id/:kc_id": handlers.apiMasteryTrend,
    "/api/cost-summary": handlers.apiCostSummary,
  };

  const startPort = configured;
  const candidates: number[] = [];
  for (let i = 0; i < PORT_FALLBACK_RANGE; i++) {
    const p = startPort + i;
    if (p > PORT_CEILING) break;
    candidates.push(p);
  }

  const lastErrors: string[] = [];
  for (const port of candidates) {
    try {
      const server = Bun.serve({
        port,
        hostname: "127.0.0.1",
        routes,
        fetch: handlers.fallback,
      });
      if (port !== configured) {
        log(
          `[femto] solo-dev HTTP bound on port ${server.port} (requested ${configured})`,
        );
      } else {
        log(`[femto] solo-dev HTTP bound on port ${server.port}`);
      }
      return {
        port: server.port,
        shutdown: async () => {
          await server.stop(true);
        },
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      lastErrors.push(`${port}: ${msg}`);
      if (!isAddressInUse(err)) {
        // Tolerate non-EADDRINUSE failures and try the next port; bun has
        // documented spurious bind errors. If none succeed, the aggregate is
        // surfaced after the loop.
      }
    }
  }
  const summary = lastErrors.join("; ");
  const failure = `[femto] solo-dev HTTP failed to bind in ${candidates[0]}–${candidates[candidates.length - 1]}: ${summary}. Set userConfig.solo_dev_port to a free port.`;
  log(failure);
  throw new Error(failure);
}

export function writeSessionPortFile(
  femtoRoot: string,
  sessionId: string,
  port: number,
): void {
  const dir = sessionDir(femtoRoot, sessionId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "solo-dev-port"), `${port}\n`, "utf-8");
}

export function readSessionPortFile(
  femtoRoot: string,
  sessionId: string,
): number | null {
  try {
    const raw = fs
      .readFileSync(path.join(sessionDir(femtoRoot, sessionId), "solo-dev-port"), "utf-8")
      .trim();
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}
