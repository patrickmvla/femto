import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { writeStateAtomic } from "../src/state-io.js";
import {
  logEvent,
  closeSessionEvents,
  _resetSessionCacheForTests,
} from "../src/events.js";
import {
  createRouteHandlers,
  MASTERY_TREND_TTL_MS,
} from "../src/solo-dev/handler.js";
import { LruCache } from "../src/solo-dev/lru-cache.js";
import {
  computeMasteryTrend,
  computeCostSummary,
  listSessionSummaries,
  readEventsTolerant,
} from "../src/solo-dev/aggregations.js";
import {
  writeSessionPortFile,
  readSessionPortFile,
} from "../src/solo-dev/server.js";
import type { SessionStateT } from "../src/state.js";

const PACKS_ROOT = path.join(__dirname, "fixtures", "packs");

let femtoRoot: string;

beforeEach(() => {
  femtoRoot = fs.mkdtempSync(path.join(os.tmpdir(), "femto-solo-dev-"));
});

afterEach(() => {
  _resetSessionCacheForTests();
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
    phase: "graded",
    reads_status: {},
    coverage: {},
    probe_log: [],
    grader_subagent_dispatched: true,
    ...partial,
  };
  writeStateAtomic(femtoRoot, state);
}

const A = "11111111-1111-4111-a111-111111111111";
const B = "22222222-2222-4222-a222-222222222222";
const C = "33333333-3333-4333-a333-333333333333";

async function jsonOf(res: Response): Promise<unknown> {
  return JSON.parse(await res.text());
}

function writeGraderMdFile(
  sessionId: string,
  kcId: string,
  mastery: number,
): void {
  const dir = path.join(femtoRoot, `session-${sessionId}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "grader.md"),
    `---\nsession_id: ${sessionId}\npack_id: multi-tenancy\npack_version: 0.2.0\ngraded_at: 2026-04-22T12:00:00Z\nper_kc_mastery:\n  ${kcId}:\n    mastery_probability: ${mastery}\n---\n\nstub.\n`,
  );
}

describe("LruCache", () => {
  it("returns undefined for missing keys", () => {
    const c = new LruCache<string, number>(10, 1000);
    expect(c.get("x")).toBeUndefined();
  });

  it("returns set values within TTL and expires after", () => {
    let now = 1000;
    const c = new LruCache<string, number>(10, 100, () => now);
    c.set("k", 42);
    expect(c.get("k")).toBe(42);
    now = 1101; // past TTL
    expect(c.get("k")).toBeUndefined();
  });

  it("evicts the oldest when over capacity", () => {
    const c = new LruCache<string, number>(2, 1000);
    c.set("a", 1);
    c.set("b", 2);
    c.set("c", 3);
    expect(c.get("a")).toBeUndefined();
    expect(c.get("b")).toBe(2);
    expect(c.get("c")).toBe(3);
  });

  it("touches recency on get to delay eviction", () => {
    const c = new LruCache<string, number>(2, 1000);
    c.set("a", 1);
    c.set("b", 2);
    c.get("a");
    c.set("c", 3);
    expect(c.get("a")).toBe(1);
    expect(c.get("b")).toBeUndefined();
  });
});

describe("readEventsTolerant", () => {
  it("returns parsed events line-by-line", () => {
    logEvent(femtoRoot, "session.started", { session_id: A, pack_id: "p" });
    logEvent(femtoRoot, "session.ended", { session_id: A });
    closeSessionEvents(A);
    const events = readEventsTolerant(femtoRoot, A);
    expect(events.map((e) => e.event)).toEqual([
      "session.started",
      "session.ended",
    ]);
  });

  it("skips malformed trailing lines", () => {
    logEvent(femtoRoot, "session.started", { session_id: A, pack_id: "p" });
    closeSessionEvents(A);
    // Append a partial line, simulating mid-write
    fs.appendFileSync(
      path.join(femtoRoot, `session-${A}`, "events.jsonl"),
      `{"event":"truncated`,
    );
    const events = readEventsTolerant(femtoRoot, A);
    expect(events.map((e) => e.event)).toEqual(["session.started"]);
  });

  it("returns [] when events.jsonl is missing", () => {
    expect(readEventsTolerant(femtoRoot, A)).toEqual([]);
  });
});

describe("aggregations", () => {
  function writeGraderEvent(
    sessionId: string,
    perKcMastery: Record<string, { mastery_probability: number }>,
  ): void {
    // grader.md is the source of truth (matches MCP get_session_status); also
    // emit the lifecycle event so test fixtures cover both surfaces.
    const dir = path.join(femtoRoot, `session-${sessionId}`);
    fs.mkdirSync(dir, { recursive: true });
    const masteryYaml = Object.entries(perKcMastery)
      .map(
        ([kc, v]) =>
          `  ${kc}:\n    mastery_probability: ${v.mastery_probability}`,
      )
      .join("\n");
    fs.writeFileSync(
      path.join(dir, "grader.md"),
      `---\nsession_id: ${sessionId}\npack_id: multi-tenancy\npack_version: 0.2.0\ngraded_at: 2026-04-22T12:00:00Z\nper_kc_mastery:\n${masteryYaml}\n---\n\n# stub\n`,
    );
    logEvent(femtoRoot, "grader.succeeded", {
      session_id: sessionId,
      attempt: 1,
      per_kc_mastery: perKcMastery,
      output_path: path.join(dir, "grader.md"),
    });
    closeSessionEvents(sessionId);
  }

  function writeCostEvent(sessionId: string, model: string, inT: number, outT: number): void {
    logEvent(femtoRoot, "estimate.session_cost", {
      session_id: sessionId,
      estimates: [
        {
          "gen_ai.operation.name": "probe_main_context",
          "gen_ai.request.model": model,
          "gen_ai.usage.input_tokens": inT,
          "gen_ai.usage.output_tokens": outT,
        },
      ],
      note: "estimates derived from output sizes; actual billing on Claude Code subscription",
    });
    closeSessionEvents(sessionId);
  }

  it("computeMasteryTrend builds a sorted time-series for a (pack, kc)", () => {
    makeSession(A, "2026-04-20T10:00:00Z");
    makeSession(B, "2026-04-22T10:00:00Z");
    makeSession(C, "2026-04-21T10:00:00Z", { pack_id: "other-pack" });
    writeGraderEvent(A, { "row-level-security": { mastery_probability: 0.55 } });
    writeGraderEvent(B, { "row-level-security": { mastery_probability: 0.85 } });
    writeGraderEvent(C, { "row-level-security": { mastery_probability: 0.99 } });

    const trend = computeMasteryTrend(
      {
        femto_root: femtoRoot,
        threshold_lookup: () => 0.6,
      },
      "multi-tenancy",
      "row-level-security",
    );
    expect(trend.points.map((p) => p.session_id)).toEqual([A, B]);
    expect(trend.points.map((p) => p.mastery_probability)).toEqual([0.55, 0.85]);
    expect(trend.points.every((p) => p.threshold === 0.6)).toBe(true);
  });

  it("listSessionSummaries returns sessions in reverse chronological order with allowed_to_emit", () => {
    makeSession(A, "2026-04-20T10:00:00Z");
    makeSession(B, "2026-04-22T10:00:00Z");
    writeGraderEvent(A, { "row-level-security": { mastery_probability: 0.55 } });
    writeGraderEvent(B, { "row-level-security": { mastery_probability: 0.85 } });

    const sessions = listSessionSummaries({
      femto_root: femtoRoot,
      threshold_lookup: () => 0.6,
      required_kcs_lookup: () => ["row-level-security"],
    });
    expect(sessions.map((s) => s.session_id)).toEqual([B, A]);
    const findS = (id: string) => sessions.find((s) => s.session_id === id)!;
    expect(findS(B).allowed_to_emit).toBe(true);
    expect(findS(A).allowed_to_emit).toBe(false);
  });

  it("computeCostSummary aggregates cost events across sessions by model", () => {
    makeSession(A, "2026-04-22T10:00:00Z");
    makeSession(B, "2026-04-22T10:00:00Z");
    writeCostEvent(A, "claude-opus-4-7", 1000, 500);
    writeCostEvent(B, "claude-haiku-4-5", 2000, 100);

    const summary = computeCostSummary(femtoRoot, 30);
    expect(summary.sessions_counted).toBe(2);
    expect(summary.total_input_tokens).toBe(3000);
    expect(summary.total_output_tokens).toBe(600);
    expect(summary.by_model["claude-opus-4-7"]).toEqual({
      input_tokens: 1000,
      output_tokens: 500,
    });
    expect(summary.by_model["claude-haiku-4-5"]).toEqual({
      input_tokens: 2000,
      output_tokens: 100,
    });
    expect(summary.note).toContain("estimates derived from output sizes");
  });
});

describe("solo-dev route handlers", () => {
  function ctx() {
    return createRouteHandlers({
      femto_root: femtoRoot,
      packs_root: PACKS_ROOT,
      retention_days: 30,
    });
  }

  function fakeReq(url: string, params: Record<string, string> = {}): Request & { params: Record<string, string> } {
    const r = new Request(url) as Request & { params: Record<string, string> };
    r.params = params;
    return r;
  }

  it("/api/sessions returns sorted sessions + retention_days", async () => {
    makeSession(A, "2026-04-20T10:00:00Z");
    makeSession(B, "2026-04-22T10:00:00Z");

    const handlers = ctx();
    const res = handlers.apiSessions(fakeReq("http://127.0.0.1/api/sessions"));
    const body = (await jsonOf(res)) as {
      retention_days: number;
      sessions: Array<{ session_id: string }>;
    };
    expect(res.status).toBe(200);
    expect(body.retention_days).toBe(30);
    expect(body.sessions.map((s) => s.session_id)).toEqual([B, A]);
  });

  it("/api/session/current returns the most recent session with detail", async () => {
    makeSession(A, "2026-04-20T10:00:00Z");
    makeSession(B, "2026-04-22T10:00:00Z");
    const handlers = ctx();
    const res = handlers.apiSessionCurrent(
      fakeReq("http://127.0.0.1/api/session/current"),
    );
    const body = (await jsonOf(res)) as {
      session: { session_id: string };
      detail: { state: { session_id: string } } | null;
    };
    expect(body.session.session_id).toBe(B);
    expect(body.detail?.state.session_id).toBe(B);
  });

  it("/api/session/current returns nulls when no sessions exist", async () => {
    const handlers = ctx();
    const res = handlers.apiSessionCurrent(
      fakeReq("http://127.0.0.1/api/session/current"),
    );
    const body = (await jsonOf(res)) as { session: unknown; detail: unknown };
    expect(body.session).toBeNull();
    expect(body.detail).toBeNull();
  });

  it("/api/sessions/:id returns 404 for unknown session", async () => {
    const handlers = ctx();
    const res = handlers.apiSessionDetail(
      Object.assign(new Request("http://127.0.0.1/api/sessions/missing"), {
        params: { session_id: "missing" },
      }) as Request & { params: { session_id: string } },
    );
    expect(res.status).toBe(404);
  });

  it("/api/sessions/:id returns full state and tolerant events", async () => {
    makeSession(A, "2026-04-22T10:00:00Z");
    logEvent(femtoRoot, "session.started", { session_id: A, pack_id: "multi-tenancy" });
    logEvent(femtoRoot, "phase.transitioned", {
      session_id: A,
      from_phase: "reads_pending",
      to_phase: "probe_active",
    });
    closeSessionEvents(A);

    const handlers = ctx();
    const res = handlers.apiSessionDetail(
      Object.assign(new Request(`http://127.0.0.1/api/sessions/${A}`), {
        params: { session_id: A },
      }) as Request & { params: { session_id: string } },
    );
    const body = (await jsonOf(res)) as {
      state: { session_id: string };
      events: Array<{ event: string }>;
    };
    expect(body.state.session_id).toBe(A);
    expect(body.events.map((e) => e.event)).toEqual([
      "session.started",
      "phase.transitioned",
    ]);
  });

  it("/api/mastery-trend caches results for 30s TTL window", async () => {
    makeSession(A, "2026-04-20T10:00:00Z");
    writeGraderMdFile(A, "row-level-security", 0.7);

    let now = 1_000_000;
    const handlers = createRouteHandlers({
      femto_root: femtoRoot,
      packs_root: PACKS_ROOT,
      retention_days: 30,
      now: () => now,
    });

    const req = Object.assign(
      new Request("http://127.0.0.1/api/mastery-trend/multi-tenancy/row-level-security"),
      { params: { pack_id: "multi-tenancy", kc_id: "row-level-security" } },
    ) as Request & { params: { pack_id: string; kc_id: string } };

    const res1 = handlers.apiMasteryTrend(req);
    const body1 = (await jsonOf(res1)) as { points: unknown[] };
    expect(body1.points).toHaveLength(1);

    // Add another session — uncached call within TTL should still return 1 point
    makeSession(B, "2026-04-22T10:00:00Z");
    writeGraderMdFile(B, "row-level-security", 0.9);
    const res2 = handlers.apiMasteryTrend(req);
    const body2 = (await jsonOf(res2)) as { points: unknown[] };
    expect(body2.points).toHaveLength(1); // still cached

    // Past TTL → recompute
    now += MASTERY_TREND_TTL_MS + 1;
    const res3 = handlers.apiMasteryTrend(req);
    const body3 = (await jsonOf(res3)) as { points: unknown[] };
    expect(body3.points).toHaveLength(2);
  });

  it("/api/cost-summary returns aggregate", async () => {
    makeSession(A, "2026-04-22T10:00:00Z");
    logEvent(femtoRoot, "estimate.session_cost", {
      session_id: A,
      estimates: [
        {
          "gen_ai.operation.name": "probe_main_context",
          "gen_ai.request.model": "claude-opus-4-7",
          "gen_ai.usage.input_tokens": 100,
          "gen_ai.usage.output_tokens": 50,
        },
      ],
      note: "x",
    });
    closeSessionEvents(A);

    const handlers = ctx();
    const res = handlers.apiCostSummary(fakeReq("http://127.0.0.1/api/cost-summary"));
    const body = (await jsonOf(res)) as {
      total_input_tokens: number;
      total_output_tokens: number;
      sessions_counted: number;
    };
    expect(body.total_input_tokens).toBe(100);
    expect(body.total_output_tokens).toBe(50);
    expect(body.sessions_counted).toBe(1);
  });

  it("fallback returns 404", async () => {
    const handlers = ctx();
    const res = handlers.fallback(fakeReq("http://127.0.0.1/nope"));
    expect(res.status).toBe(404);
  });
});

describe("session port file", () => {
  it("writeSessionPortFile + readSessionPortFile round-trip", () => {
    fs.mkdirSync(path.join(femtoRoot, `session-${A}`), { recursive: true });
    writeSessionPortFile(femtoRoot, A, 4789);
    expect(readSessionPortFile(femtoRoot, A)).toBe(4789);
  });

  it("returns null when port file missing", () => {
    expect(readSessionPortFile(femtoRoot, "11111111-1111-4111-a111-111111111111")).toBeNull();
  });
});
