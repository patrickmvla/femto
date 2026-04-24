import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  logEvent,
  closeSessionEvents,
  estimateSessionCost,
  eventsPath,
  TOKENS_PER_BYTE,
  _resetSessionCacheForTests,
} from "../src/events.js";

let femtoRoot: string;

beforeEach(() => {
  femtoRoot = fs.mkdtempSync(path.join(os.tmpdir(), "femto-events-"));
});

afterEach(() => {
  _resetSessionCacheForTests();
});

const SESSION = "11111111-1111-4111-a111-111111111111";

function readEvents(sessionId: string): Array<Record<string, unknown>> {
  const p = eventsPath(femtoRoot, sessionId);
  if (!fs.existsSync(p)) return [];
  return fs
    .readFileSync(p, "utf-8")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line));
}

describe("events", () => {
  it("writes one NDJSON line per event to <session-dir>/events.jsonl", () => {
    logEvent(femtoRoot, "session.started", {
      session_id: SESSION,
      pack_id: "multi-tenancy",
    });
    logEvent(femtoRoot, "phase.transitioned", {
      session_id: SESSION,
      from_phase: "reads_pending",
      to_phase: "probe_active",
    });
    closeSessionEvents(SESSION);

    const events = readEvents(SESSION);
    expect(events).toHaveLength(2);
    expect(events[0].event).toBe("session.started");
    expect(events[0].session_id).toBe(SESSION);
    expect(events[0].pack_id).toBe("multi-tenancy");
    expect(events[1].event).toBe("phase.transitioned");
    expect(events[1].from_phase).toBe("reads_pending");
  });

  it("appends across multiple log calls in one session", () => {
    for (let i = 0; i < 5; i++) {
      logEvent(femtoRoot, "probe.turn_recorded", {
        session_id: SESSION,
        turn_index: i + 1,
        kcs_touched: ["row-level-security"],
      });
    }
    closeSessionEvents(SESSION);
    const events = readEvents(SESSION);
    expect(events).toHaveLength(5);
    expect(events.map((e) => e.turn_index)).toEqual([1, 2, 3, 4, 5]);
  });

  it("isolates per-session output files", () => {
    const otherSession = "22222222-2222-4222-a222-222222222222";
    logEvent(femtoRoot, "session.started", {
      session_id: SESSION,
      pack_id: "p1",
    });
    logEvent(femtoRoot, "session.started", {
      session_id: otherSession,
      pack_id: "p2",
    });
    closeSessionEvents(SESSION);
    closeSessionEvents(otherSession);

    expect(readEvents(SESSION)).toHaveLength(1);
    expect(readEvents(otherSession)).toHaveLength(1);
    expect(readEvents(SESSION)[0].pack_id).toBe("p1");
    expect(readEvents(otherSession)[0].pack_id).toBe("p2");
  });
});

describe("estimateSessionCost", () => {
  it("returns OTel GenAI attribute names + the estimates note", () => {
    // Set up empty session (no files)
    fs.mkdirSync(path.join(femtoRoot, `session-${SESSION}`), { recursive: true });
    const event = estimateSessionCost({
      femto_root: femtoRoot,
      session_id: SESSION,
    });
    expect(event.event).toBe("estimate.session_cost");
    expect(event.session_id).toBe(SESSION);
    expect(event.note).toContain("estimates derived from output sizes");
    expect(event.estimates).toHaveLength(3);
    expect(event.estimates.map((e) => e["gen_ai.operation.name"]).sort()).toEqual([
      "grader",
      "probe_main_context",
      "reader",
    ]);
    for (const op of event.estimates) {
      expect(op).toHaveProperty("gen_ai.request.model");
      expect(op).toHaveProperty("gen_ai.usage.input_tokens");
      expect(op).toHaveProperty("gen_ai.usage.output_tokens");
    }
  });

  it("derives output_tokens from probe-log.md / grader.md / reads/*.md byte sizes", () => {
    const dir = path.join(femtoRoot, `session-${SESSION}`);
    fs.mkdirSync(path.join(dir, "reads"), { recursive: true });
    const probeContent = "x".repeat(400); // 400 bytes
    const graderContent = "y".repeat(800);
    const readContent = "z".repeat(1200);
    fs.writeFileSync(path.join(dir, "probe-log.md"), probeContent);
    fs.writeFileSync(path.join(dir, "grader.md"), graderContent);
    fs.writeFileSync(path.join(dir, "reads", "schema.md"), readContent);

    const event = estimateSessionCost({
      femto_root: femtoRoot,
      session_id: SESSION,
    });
    const probe = event.estimates.find(
      (e) => e["gen_ai.operation.name"] === "probe_main_context",
    )!;
    const grader = event.estimates.find(
      (e) => e["gen_ai.operation.name"] === "grader",
    )!;
    const reader = event.estimates.find(
      (e) => e["gen_ai.operation.name"] === "reader",
    )!;
    expect(probe["gen_ai.usage.output_tokens"]).toBe(
      Math.round(400 * TOKENS_PER_BYTE),
    );
    expect(grader["gen_ai.usage.input_tokens"]).toBe(
      Math.round(400 * TOKENS_PER_BYTE),
    );
    expect(grader["gen_ai.usage.output_tokens"]).toBe(
      Math.round(800 * TOKENS_PER_BYTE),
    );
    expect(reader["gen_ai.usage.output_tokens"]).toBe(
      Math.round(1200 * TOKENS_PER_BYTE),
    );
  });

  it("uses default model names when not overridden", () => {
    fs.mkdirSync(path.join(femtoRoot, `session-${SESSION}`), { recursive: true });
    const event = estimateSessionCost({
      femto_root: femtoRoot,
      session_id: SESSION,
    });
    const probe = event.estimates.find(
      (e) => e["gen_ai.operation.name"] === "probe_main_context",
    )!;
    expect(probe["gen_ai.request.model"]).toBe("claude-opus-4-7");
    const reader = event.estimates.find(
      (e) => e["gen_ai.operation.name"] === "reader",
    )!;
    expect(reader["gen_ai.request.model"]).toBe("claude-haiku-4-5");
  });
});
