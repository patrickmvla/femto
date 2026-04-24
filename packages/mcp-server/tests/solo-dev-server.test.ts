import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  startHttpServer,
  type RunningHttpServer,
} from "../src/solo-dev/server.js";
import { writeStateAtomic } from "../src/state-io.js";
import type { SessionStateT } from "../src/state.js";

const PACKS_ROOT = path.join(__dirname, "fixtures", "packs");

let femtoRoot: string;
let server: RunningHttpServer | null = null;

beforeEach(() => {
  femtoRoot = fs.mkdtempSync(path.join(os.tmpdir(), "femto-server-"));
});

afterEach(async () => {
  if (server) {
    await server.shutdown();
    server = null;
  }
});

function makeSession(sessionId: string, partial: Partial<SessionStateT> = {}): void {
  writeStateAtomic(femtoRoot, {
    session_id: sessionId,
    pack_id: "multi-tenancy",
    pack_version: "0.2.0",
    plugin_version: "0.1.0",
    created_at: "2026-04-22T10:00:00Z",
    phase: "reads_pending",
    reads_status: {},
    coverage: {},
    probe_log: [],
    grader_subagent_dispatched: false,
    ...partial,
  });
}

const A = "11111111-1111-4111-a111-111111111111";

const isBunRuntime = typeof (globalThis as { Bun?: unknown }).Bun !== "undefined";
const itBun = isBunRuntime ? it : it.skip;

// Tests use a high port unlikely to collide with any local service. Bun's
// `port: 0` would be ideal but starting from a fixed offset exercises the
// fallback range too.
const TEST_PORT_BASE = 47890;

describe("startHttpServer (Bun runtime)", () => {
  itBun("binds the HTTP server and serves routes end-to-end", async () => {
    makeSession(A);
    server = await startHttpServer({
      femto_root: femtoRoot,
      packs_root: PACKS_ROOT,
      retention_days: 30,
      configured_port: TEST_PORT_BASE,
      log: () => {},
    });
    expect(server.port).toBeGreaterThanOrEqual(TEST_PORT_BASE);
    expect(server.port).toBeLessThan(TEST_PORT_BASE + 10);

    const res = await fetch(
      `http://127.0.0.1:${server.port}/api/sessions`,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { sessions: Array<{ session_id: string }> };
    expect(body.sessions[0].session_id).toBe(A);
  });

  itBun("serves /me with the configured index_html", async () => {
    server = await startHttpServer({
      femto_root: femtoRoot,
      packs_root: PACKS_ROOT,
      retention_days: 30,
      configured_port: TEST_PORT_BASE + 100,
      log: () => {},
      index_html: new Response("<!doctype html><h1>femto</h1>", {
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
    });

    const res = await fetch(`http://127.0.0.1:${server.port}/me`);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain("femto");
  });

  itBun("serves /me placeholder when index_html omitted", async () => {
    server = await startHttpServer({
      femto_root: femtoRoot,
      packs_root: PACKS_ROOT,
      retention_days: 30,
      configured_port: TEST_PORT_BASE + 200,
      log: () => {},
    });
    const res = await fetch(`http://127.0.0.1:${server.port}/me`);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain("solo-dev dashboard not bundled");
  });

  itBun("falls back to next port when configured port is taken", async () => {
    // Bind first server on TEST_PORT_BASE+300; second should land on +301
    const first = await startHttpServer({
      femto_root: femtoRoot,
      packs_root: PACKS_ROOT,
      retention_days: 30,
      configured_port: TEST_PORT_BASE + 300,
      log: () => {},
    });
    try {
      const second = await startHttpServer({
        femto_root: femtoRoot,
        packs_root: PACKS_ROOT,
        retention_days: 30,
        configured_port: TEST_PORT_BASE + 300,
        log: () => {},
      });
      expect(second.port).toBe(TEST_PORT_BASE + 301);
      await second.shutdown();
    } finally {
      await first.shutdown();
    }
  });

  itBun("returns 404 for an unknown route via fallback handler", async () => {
    server = await startHttpServer({
      femto_root: femtoRoot,
      packs_root: PACKS_ROOT,
      retention_days: 30,
      configured_port: TEST_PORT_BASE + 400,
      log: () => {},
    });
    const res = await fetch(`http://127.0.0.1:${server.port}/nonexistent`);
    expect(res.status).toBe(404);
  });
});
