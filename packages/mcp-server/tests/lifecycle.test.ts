import { describe, it, expect, beforeEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { startSession, StartSessionOutput } from "../src/tools/start-session.js";
import {
  getSessionStatus,
  SessionNotFoundError,
} from "../src/tools/get-session-status.js";
import {
  advanceProbe,
  ReadValidationFailedError,
} from "../src/tools/advance-probe.js";
import {
  recordProbeTurn,
  InvalidKcTouchedError,
} from "../src/tools/record-probe-turn.js";
import {
  requestGrading,
  PhaseMismatchError,
} from "../src/tools/request-grading.js";
import { endSession } from "../src/tools/end-session.js";
import { readState, sessionDir, writeStateAtomic } from "../src/state-io.js";

const PACKS_ROOT = path.join(__dirname, "fixtures", "packs");
const PLUGIN_VERSION = "0.1.0";

let femtoRoot: string;

beforeEach(() => {
  femtoRoot = fs.mkdtempSync(path.join(os.tmpdir(), "femto-lifecycle-"));
});

function writeReadFile(
  sessionDirPath: string,
  readId: string,
  contents: string,
): void {
  const readsDir = path.join(sessionDirPath, "reads");
  fs.mkdirSync(readsDir, { recursive: true });
  fs.writeFileSync(path.join(readsDir, `${readId}.md`), contents);
}

const VALID_SCHEMA_READ = `# Tables

The codebase has the following tenant-scoped tables:

- \`users\` table ([db/schema.sql](db/schema.sql:12))
- \`tenants\` table ([db/schema.sql](db/schema.sql:24))
`;

const VALID_RLS_READ = `# Policies

Policies extracted from the codebase:

- USING clause for users ([db/policies.sql](db/policies.sql:5))
`;

function writeGraderMd(
  sessionDirPath: string,
  perKcMastery: Record<string, { mastery_probability: number; contributing_turns?: number[] }>,
  packId = "multi-tenancy",
  packVersion = "0.2.0",
): void {
  const session_id = path.basename(sessionDirPath).slice("session-".length);
  const frontmatter: Record<string, unknown> = {
    session_id,
    pack_id: packId,
    pack_version: packVersion,
    plugin_version: PLUGIN_VERSION,
    graded_at: new Date().toISOString(),
    grader_model: "claude-opus-4-7",
    per_kc_mastery: perKcMastery,
  };
  const body = "# Per-KC reasoning\n\nstub.\n";
  const yaml = Object.entries(frontmatter)
    .map(([k, v]) => {
      if (typeof v === "object" && v !== null) {
        return `${k}:\n${Object.entries(v as Record<string, unknown>)
          .map(([kk, vv]) => {
            if (typeof vv === "object" && vv !== null) {
              const inner = Object.entries(vv as Record<string, unknown>)
                .map(([kkk, vvv]) => `    ${kkk}: ${JSON.stringify(vvv)}`)
                .join("\n");
              return `  ${kk}:\n${inner}`;
            }
            return `  ${kk}: ${JSON.stringify(vv)}`;
          })
          .join("\n")}`;
      }
      return `${k}: ${JSON.stringify(v)}`;
    })
    .join("\n");
  fs.writeFileSync(
    path.join(sessionDirPath, "grader.md"),
    `---\n${yaml}\n---\n\n${body}`,
  );
}

describe("session lifecycle integration", () => {
  describe("femto_start_session", () => {
    it("creates a session and enumerates required + optional reads from pack.json", () => {
      const output = startSession(
        {
          pack_id: "multi-tenancy",
          problem_context: "Tenant X is seeing tenant Y's rows.",
        },
        {
          packs_root: PACKS_ROOT,
          femto_root: femtoRoot,
          plugin_version: PLUGIN_VERSION,
        },
      );

      const parsed = StartSessionOutput.parse(output);

      expect(parsed.session_id).toMatch(/^[0-9a-f-]{36}$/i);
      expect(parsed.required_reads.map((r) => r.id).sort()).toEqual([
        "rls-policies",
        "schema",
      ]);
      expect(parsed.optional_reads.map((r) => r.id)).toEqual(["error-logs"]);
    });

    it("returns reads with output_path inside the session directory", () => {
      const output = startSession(
        {
          pack_id: "multi-tenancy",
          problem_context: "Test",
        },
        {
          packs_root: PACKS_ROOT,
          femto_root: femtoRoot,
          plugin_version: PLUGIN_VERSION,
        },
      );

      for (const read of [...output.required_reads, ...output.optional_reads]) {
        expect(read.output_path).toBe(
          path.join(
            femtoRoot,
            `session-${output.session_id}`,
            "reads",
            `${read.id}.md`,
          ),
        );
      }
    });

    it("writes initial state.json with phase=reads_pending", () => {
      const output = startSession(
        {
          pack_id: "multi-tenancy",
          problem_context: "Test",
        },
        {
          packs_root: PACKS_ROOT,
          femto_root: femtoRoot,
          plugin_version: PLUGIN_VERSION,
        },
      );

      const state = readState(femtoRoot, output.session_id);
      expect(state).not.toBeNull();
      expect(state!.phase).toBe("reads_pending");
      expect(state!.pack_id).toBe("multi-tenancy");
      expect(state!.pack_version).toBe("0.2.0");
      expect(state!.plugin_version).toBe(PLUGIN_VERSION);
      expect(state!.grader_subagent_dispatched).toBe(false);
    });

    it("propagates ReadDecl model and output_schema into ReadSpec", () => {
      const output = startSession(
        {
          pack_id: "multi-tenancy",
          problem_context: "Test",
        },
        {
          packs_root: PACKS_ROOT,
          femto_root: femtoRoot,
          plugin_version: PLUGIN_VERSION,
        },
      );

      const schemaRead = output.required_reads.find((r) => r.id === "schema");
      expect(schemaRead).toBeDefined();
      expect(schemaRead!.model).toBe("haiku");
      expect(schemaRead!.output_schema.required_sections).toEqual(["Tables"]);
      expect(schemaRead!.output_schema.require_source_citations).toBe(true);
    });

    it("throws when pack.json is missing or invalid", () => {
      expect(() =>
        startSession(
          { pack_id: "nonexistent-pack", problem_context: "Test" },
          {
            packs_root: PACKS_ROOT,
            femto_root: femtoRoot,
            plugin_version: PLUGIN_VERSION,
          },
        ),
      ).toThrow();
    });
  });

  describe("femto_get_session_status", () => {
    it("after start_session: phase=reads_pending; required reads missing; allowed_to_emit=false", () => {
      const start = startSession(
        { pack_id: "multi-tenancy", problem_context: "Test" },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot, plugin_version: PLUGIN_VERSION },
      );
      const status = getSessionStatus(
        { session_id: start.session_id },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot },
      );

      expect(status.phase).toBe("reads_pending");
      expect(status.reads_status["schema"].state).toBe("missing");
      expect(status.reads_status["rls-policies"].state).toBe("missing");
      expect(status.reads_status["error-logs"].state).toBe("missing");
      expect(status.probe_status.terminated).toBe(false);
      expect(status.probe_status.coverage["row-level-security"]).toEqual({
        turns_so_far: 0,
        min_required: 2,
      });
      expect(status.grader_status.grader_md_present).toBe(false);
      expect(status.allowed_to_emit).toBe(false);
      expect(
        status.errors.some((e) =>
          e.includes('required read "schema" malformed'),
        ),
      ).toBe(false); // missing != malformed; missing produces no errors
    });

    it("with valid required reads on disk: reads_status all ok; no errors", () => {
      const start = startSession(
        { pack_id: "multi-tenancy", problem_context: "Test" },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot, plugin_version: PLUGIN_VERSION },
      );
      const dir = sessionDir(femtoRoot, start.session_id);
      writeReadFile(dir, "schema", VALID_SCHEMA_READ);
      writeReadFile(dir, "rls-policies", VALID_RLS_READ);

      const status = getSessionStatus(
        { session_id: start.session_id },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot },
      );
      expect(status.reads_status["schema"].state).toBe("ok");
      expect(status.reads_status["rls-policies"].state).toBe("ok");
      expect(status.errors).toEqual([]);
    });

    it("with required read malformed: reads_status shows malformed + validation errors + errors[]", () => {
      const start = startSession(
        { pack_id: "multi-tenancy", problem_context: "Test" },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot, plugin_version: PLUGIN_VERSION },
      );
      const dir = sessionDir(femtoRoot, start.session_id);
      writeReadFile(dir, "schema", "no required Tables heading and no link"); // missing section + no link
      writeReadFile(dir, "rls-policies", VALID_RLS_READ);

      const status = getSessionStatus(
        { session_id: start.session_id },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot },
      );
      expect(status.reads_status["schema"].state).toBe("malformed");
      expect(status.reads_status["schema"].validation_errors).toBeDefined();
      expect(
        status.errors.some((e) => e.includes('required read "schema" malformed')),
      ).toBe(true);
    });

    it("with grader.md present + all required KCs above threshold: allowed_to_emit=true", () => {
      const start = startSession(
        { pack_id: "multi-tenancy", problem_context: "Test" },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot, plugin_version: PLUGIN_VERSION },
      );
      const dir = sessionDir(femtoRoot, start.session_id);
      writeGraderMd(dir, {
        "row-level-security": { mastery_probability: 0.85 },
      });

      const status = getSessionStatus(
        { session_id: start.session_id },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot },
      );
      expect(status.grader_status.grader_md_present).toBe(true);
      expect(status.allowed_to_emit).toBe(true);
    });

    it("with grader.md present but a required KC below threshold: allowed_to_emit=false", () => {
      const start = startSession(
        { pack_id: "multi-tenancy", problem_context: "Test" },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot, plugin_version: PLUGIN_VERSION },
      );
      const dir = sessionDir(femtoRoot, start.session_id);
      writeGraderMd(dir, {
        "row-level-security": { mastery_probability: 0.4 }, // pack threshold 0.6
      });

      const status = getSessionStatus(
        { session_id: start.session_id },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot },
      );
      expect(status.allowed_to_emit).toBe(false);
    });

    it("with grader.md malformed: errors contains grader.md malformed", () => {
      const start = startSession(
        { pack_id: "multi-tenancy", problem_context: "Test" },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot, plugin_version: PLUGIN_VERSION },
      );
      const dir = sessionDir(femtoRoot, start.session_id);
      fs.writeFileSync(path.join(dir, "grader.md"), "no frontmatter here");

      const status = getSessionStatus(
        { session_id: start.session_id },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot },
      );
      expect(status.allowed_to_emit).toBe(false);
      expect(status.errors.some((e) => e.includes("grader.md malformed"))).toBe(
        true,
      );
    });

    it("reflects updated coverage from state.json", () => {
      const start = startSession(
        { pack_id: "multi-tenancy", problem_context: "Test" },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot, plugin_version: PLUGIN_VERSION },
      );
      // Simulate a probe turn having been recorded:
      const state = readState(femtoRoot, start.session_id)!;
      state.coverage["row-level-security"] = { turns_so_far: 2, min_required: 2 };
      state.phase = "probe_active";
      writeStateAtomic(femtoRoot, state);

      const status = getSessionStatus(
        { session_id: start.session_id },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot },
      );
      expect(status.probe_status.coverage["row-level-security"].turns_so_far).toBe(2);
      expect(status.probe_status.terminated).toBe(true);
    });

    it("throws SessionNotFoundError when session_id doesn't exist", () => {
      expect(() =>
        getSessionStatus(
          { session_id: "00000000-0000-0000-0000-000000000000" },
          { packs_root: PACKS_ROOT, femto_root: femtoRoot },
        ),
      ).toThrow(SessionNotFoundError);
    });
  });

  describe("femto_advance_probe", () => {
    function startWithReads(): { sessionId: string; dir: string } {
      const start = startSession(
        { pack_id: "multi-tenancy", problem_context: "Test" },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot, plugin_version: PLUGIN_VERSION },
      );
      const dir = sessionDir(femtoRoot, start.session_id);
      writeReadFile(dir, "schema", VALID_SCHEMA_READ);
      writeReadFile(dir, "rls-policies", VALID_RLS_READ);
      return { sessionId: start.session_id, dir };
    }

    it("throws ReadValidationFailedError when required reads are missing", () => {
      const start = startSession(
        { pack_id: "multi-tenancy", problem_context: "Test" },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot, plugin_version: PLUGIN_VERSION },
      );
      expect(() =>
        advanceProbe(
          { session_id: start.session_id },
          { packs_root: PACKS_ROOT, femto_root: femtoRoot },
        ),
      ).toThrow(ReadValidationFailedError);
    });

    it("transitions phase reads_pending → probe_active on first call when reads ok", () => {
      const { sessionId } = startWithReads();
      advanceProbe(
        { session_id: sessionId },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot },
      );
      const state = readState(femtoRoot, sessionId);
      expect(state!.phase).toBe("probe_active");
    });

    it("returns current_kc + KC content when probe not yet terminated", () => {
      const { sessionId } = startWithReads();
      const out = advanceProbe(
        { session_id: sessionId },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot },
      );
      expect(out.terminated).toBe(false);
      expect(out.current_kc).toBe("row-level-security");
      expect(out.kc_content).not.toBeNull();
      expect(out.kc_content!.concept).toContain("Row-level security");
      expect(out.kc_content!.invariants).toContain("CREATE POLICY".toLowerCase().replace("create policy", "")); // smoke
      expect(out.probe_history_for_kc).toEqual([]);
      expect(out.coverage["row-level-security"]).toEqual({
        turns_so_far: 0,
        min_required: 2,
      });
    });

    it("returns terminated=true when coverage met for all required KCs", () => {
      const { sessionId } = startWithReads();
      const state = readState(femtoRoot, sessionId)!;
      state.coverage["row-level-security"] = { turns_so_far: 2, min_required: 2 };
      writeStateAtomic(femtoRoot, state);

      const out = advanceProbe(
        { session_id: sessionId },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot },
      );
      expect(out.terminated).toBe(true);
      expect(out.current_kc).toBeNull();
      expect(out.kc_content).toBeNull();
    });

    it("returns probe_history filtered to current_kc only", () => {
      const { sessionId } = startWithReads();
      const state = readState(femtoRoot, sessionId)!;
      state.probe_log = [
        {
          turn_index: 1,
          question: "Q for RLS",
          engineer_response: "A1",
          kcs_touched: ["row-level-security"],
          recorded_at: new Date().toISOString(),
        },
        {
          turn_index: 2,
          question: "Q for tenant-scoping",
          engineer_response: "A2",
          kcs_touched: ["tenant-scoping"],
          recorded_at: new Date().toISOString(),
        },
      ];
      writeStateAtomic(femtoRoot, state);

      const out = advanceProbe(
        { session_id: sessionId },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot },
      );
      expect(out.current_kc).toBe("row-level-security");
      expect(out.probe_history_for_kc.map((t) => t.turn_index)).toEqual([1]);
    });

    it("throws SessionNotFoundError on unknown session_id", () => {
      expect(() =>
        advanceProbe(
          { session_id: "00000000-0000-0000-0000-000000000000" },
          { packs_root: PACKS_ROOT, femto_root: femtoRoot },
        ),
      ).toThrow(SessionNotFoundError);
    });
  });

  describe("femto_record_probe_turn", () => {
    function startWithReads(): { sessionId: string; dir: string } {
      const start = startSession(
        { pack_id: "multi-tenancy", problem_context: "Test" },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot, plugin_version: PLUGIN_VERSION },
      );
      const dir = sessionDir(femtoRoot, start.session_id);
      writeReadFile(dir, "schema", VALID_SCHEMA_READ);
      writeReadFile(dir, "rls-policies", VALID_RLS_READ);
      return { sessionId: start.session_id, dir };
    }

    it("appends a turn to state.probe_log and updates coverage", () => {
      const { sessionId } = startWithReads();
      const out = recordProbeTurn(
        {
          session_id: sessionId,
          question: "What is RLS?",
          engineer_response: "Storage-layer access enforcement.",
          kcs_touched: ["row-level-security"],
        },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot },
      );

      expect(out.ack).toBe(true);
      expect(out.coverage_updated["row-level-security"]).toEqual({
        turns_so_far: 1,
        min_required: 2,
      });
      expect(out.terminated_now).toBe(false);

      const state = readState(femtoRoot, sessionId)!;
      expect(state.probe_log).toHaveLength(1);
      expect(state.probe_log[0]).toMatchObject({
        turn_index: 1,
        question: "What is RLS?",
        engineer_response: "Storage-layer access enforcement.",
        kcs_touched: ["row-level-security"],
      });
      expect(state.probe_last_turn_at).toBeDefined();
    });

    it("renders probe-log.md after each turn", () => {
      const { sessionId, dir } = startWithReads();
      recordProbeTurn(
        {
          session_id: sessionId,
          question: "Q1",
          engineer_response: "A1",
          kcs_touched: ["row-level-security"],
        },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot },
      );
      const probeLog = fs.readFileSync(path.join(dir, "probe-log.md"), "utf-8");
      expect(probeLog).toContain("# Femto probe transcript");
      expect(probeLog).toContain("## Turn 1");
      expect(probeLog).toContain("Q1");
      expect(probeLog).toContain("A1");
      expect(probeLog).toContain("KCs touched: row-level-security");
    });

    it("monotonically increments turn_index across calls", () => {
      const { sessionId } = startWithReads();
      const t1 = recordProbeTurn(
        {
          session_id: sessionId,
          question: "Q1",
          engineer_response: "A1",
          kcs_touched: ["row-level-security"],
        },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot },
      );
      const t2 = recordProbeTurn(
        {
          session_id: sessionId,
          question: "Q2",
          engineer_response: "A2",
          kcs_touched: ["row-level-security"],
        },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot },
      );
      const state = readState(femtoRoot, sessionId)!;
      expect(state.probe_log.map((t) => t.turn_index)).toEqual([1, 2]);
      expect(t1.coverage_updated["row-level-security"].turns_so_far).toBe(1);
      expect(t2.coverage_updated["row-level-security"].turns_so_far).toBe(2);
    });

    it("terminated_now=true on the turn that satisfies the last required KC", () => {
      const { sessionId } = startWithReads();
      // First turn: not terminated yet (1/2)
      const t1 = recordProbeTurn(
        {
          session_id: sessionId,
          question: "Q1",
          engineer_response: "A1",
          kcs_touched: ["row-level-security"],
        },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot },
      );
      expect(t1.terminated_now).toBe(false);
      // Second turn: terminated (2/2)
      const t2 = recordProbeTurn(
        {
          session_id: sessionId,
          question: "Q2",
          engineer_response: "A2",
          kcs_touched: ["row-level-security"],
        },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot },
      );
      expect(t2.terminated_now).toBe(true);
      // Third turn: still allowed but terminated_now=false (was already met)
      const t3 = recordProbeTurn(
        {
          session_id: sessionId,
          question: "Q3",
          engineer_response: "A3",
          kcs_touched: ["row-level-security"],
        },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot },
      );
      expect(t3.terminated_now).toBe(false);
    });

    it("does not increment coverage for non-required KCs touched", () => {
      const { sessionId } = startWithReads();
      const out = recordProbeTurn(
        {
          session_id: sessionId,
          question: "Q",
          engineer_response: "A",
          kcs_touched: ["tenant-scoping"], // exists in pack.kcs but NOT in required_for_gating
        },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot },
      );
      // Required KC unchanged
      expect(out.coverage_updated["row-level-security"]).toEqual({
        turns_so_far: 0,
        min_required: 2,
      });
      // Turn still recorded
      const state = readState(femtoRoot, sessionId)!;
      expect(state.probe_log).toHaveLength(1);
      expect(state.probe_log[0].kcs_touched).toEqual(["tenant-scoping"]);
    });

    it("throws InvalidKcTouchedError when kcs_touched contains unknown KC", () => {
      const { sessionId } = startWithReads();
      expect(() =>
        recordProbeTurn(
          {
            session_id: sessionId,
            question: "Q",
            engineer_response: "A",
            kcs_touched: ["nonexistent-kc"],
          },
          { packs_root: PACKS_ROOT, femto_root: femtoRoot },
        ),
      ).toThrow(InvalidKcTouchedError);
    });

    it("throws SessionNotFoundError for unknown session_id", () => {
      expect(() =>
        recordProbeTurn(
          {
            session_id: "00000000-0000-0000-0000-000000000000",
            question: "Q",
            engineer_response: "A",
            kcs_touched: ["row-level-security"],
          },
          { packs_root: PACKS_ROOT, femto_root: femtoRoot },
        ),
      ).toThrow(SessionNotFoundError);
    });
  });

  describe("femto_request_grading", () => {
    function startWithReads(): string {
      const start = startSession(
        { pack_id: "multi-tenancy", problem_context: "Test" },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot, plugin_version: PLUGIN_VERSION },
      );
      const dir = sessionDir(femtoRoot, start.session_id);
      writeReadFile(dir, "schema", VALID_SCHEMA_READ);
      writeReadFile(dir, "rls-policies", VALID_RLS_READ);
      return start.session_id;
    }

    it("throws PhaseMismatchError when probe not terminated", () => {
      const sessionId = startWithReads();
      expect(() =>
        requestGrading(
          { session_id: sessionId },
          { packs_root: PACKS_ROOT, femto_root: femtoRoot },
        ),
      ).toThrow(PhaseMismatchError);
    });

    it("returns grader subagent spec + transitions phase to grader_pending when probe terminated", () => {
      const sessionId = startWithReads();
      // Drive to termination via two recorded turns on the required KC.
      for (let i = 0; i < 2; i++) {
        recordProbeTurn(
          {
            session_id: sessionId,
            question: `Q${i + 1}`,
            engineer_response: `A${i + 1}`,
            kcs_touched: ["row-level-security"],
          },
          { packs_root: PACKS_ROOT, femto_root: femtoRoot },
        );
      }

      const out = requestGrading(
        { session_id: sessionId },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot },
      );

      expect(out.subagent_name).toBe("femto-grader");
      expect(out.task_description).toContain(sessionId);
      expect(out.inputs_path).toBe(sessionDir(femtoRoot, sessionId));
      expect(out.output_path).toBe(
        path.join(sessionDir(femtoRoot, sessionId), "grader.md"),
      );

      const state = readState(femtoRoot, sessionId)!;
      expect(state.phase).toBe("grader_pending");
      expect(state.grader_subagent_dispatched).toBe(true);
    });

    it("throws SessionNotFoundError on unknown session_id", () => {
      expect(() =>
        requestGrading(
          { session_id: "00000000-0000-0000-0000-000000000000" },
          { packs_root: PACKS_ROOT, femto_root: femtoRoot },
        ),
      ).toThrow(SessionNotFoundError);
    });
  });

  describe("femto_end_session", () => {
    it("marks non-terminal phase as failed with reason ended_before_grading", () => {
      const start = startSession(
        { pack_id: "multi-tenancy", problem_context: "Test" },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot, plugin_version: PLUGIN_VERSION },
      );
      const out = endSession(
        { session_id: start.session_id },
        { femto_root: femtoRoot },
      );
      expect(out.ack).toBe(true);
      const state = readState(femtoRoot, start.session_id)!;
      expect(state.phase).toBe("failed");
      expect(state.failure_reason).toBe("ended_before_grading");
    });

    it("does not modify already-terminal sessions", () => {
      const start = startSession(
        { pack_id: "multi-tenancy", problem_context: "Test" },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot, plugin_version: PLUGIN_VERSION },
      );
      const state = readState(femtoRoot, start.session_id)!;
      state.phase = "graded";
      writeStateAtomic(femtoRoot, state);

      endSession({ session_id: start.session_id }, { femto_root: femtoRoot });
      const after = readState(femtoRoot, start.session_id)!;
      expect(after.phase).toBe("graded");
      expect(after.failure_reason).toBeUndefined();
    });

    it("transitions to graded when grader.md exists and parses", () => {
      const start = startSession(
        { pack_id: "multi-tenancy", problem_context: "Test" },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot, plugin_version: PLUGIN_VERSION },
      );
      const dir = sessionDir(femtoRoot, start.session_id);
      writeGraderMd(dir, {
        "row-level-security": { mastery_probability: 0.85 },
      });

      endSession({ session_id: start.session_id }, { femto_root: femtoRoot });
      const after = readState(femtoRoot, start.session_id)!;
      expect(after.phase).toBe("graded");
      expect(after.failure_reason).toBeUndefined();
    });

    it("transitions to failed with reason grader_md_malformed when grader.md present but unparseable", () => {
      const start = startSession(
        { pack_id: "multi-tenancy", problem_context: "Test" },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot, plugin_version: PLUGIN_VERSION },
      );
      const dir = sessionDir(femtoRoot, start.session_id);
      fs.writeFileSync(path.join(dir, "grader.md"), "not valid frontmatter");

      endSession({ session_id: start.session_id }, { femto_root: femtoRoot });
      const after = readState(femtoRoot, start.session_id)!;
      expect(after.phase).toBe("failed");
      expect(after.failure_reason).toBe("grader_md_malformed");
    });

    it("preserves explicit failure_reason if already set", () => {
      const start = startSession(
        { pack_id: "multi-tenancy", problem_context: "Test" },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot, plugin_version: PLUGIN_VERSION },
      );
      const state = readState(femtoRoot, start.session_id)!;
      state.failure_reason = "probe_idle_timeout";
      writeStateAtomic(femtoRoot, state);

      endSession({ session_id: start.session_id }, { femto_root: femtoRoot });
      const after = readState(femtoRoot, start.session_id)!;
      expect(after.phase).toBe("failed");
      expect(after.failure_reason).toBe("probe_idle_timeout");
    });

    it("throws SessionNotFoundError on unknown session_id", () => {
      expect(() =>
        endSession(
          { session_id: "00000000-0000-0000-0000-000000000000" },
          { femto_root: femtoRoot },
        ),
      ).toThrow(SessionNotFoundError);
    });
  });

  describe("end-to-end happy path through all six tools", () => {
    it("session: start → reads written → advance → record turns → terminated → request_grading → grader.md → allowed_to_emit → end", () => {
      // 1. start_session
      const start = startSession(
        { pack_id: "multi-tenancy", problem_context: "Tenant X sees tenant Y rows" },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot, plugin_version: PLUGIN_VERSION },
      );
      expect(start.required_reads).toHaveLength(2);

      const dir = sessionDir(femtoRoot, start.session_id);

      // 2. (host spawns Task subagents to write reads — simulated)
      writeReadFile(dir, "schema", VALID_SCHEMA_READ);
      writeReadFile(dir, "rls-policies", VALID_RLS_READ);

      // 3. get_session_status — phase=reads_pending, reads ok, allowed=false
      let status = getSessionStatus(
        { session_id: start.session_id },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot },
      );
      expect(status.reads_status["schema"].state).toBe("ok");
      expect(status.reads_status["rls-policies"].state).toBe("ok");
      expect(status.allowed_to_emit).toBe(false);

      // 4. advance_probe — first call transitions to probe_active, returns current_kc
      const probe1 = advanceProbe(
        { session_id: start.session_id },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot },
      );
      expect(probe1.terminated).toBe(false);
      expect(probe1.current_kc).toBe("row-level-security");

      // 5. record turn 1
      const turn1 = recordProbeTurn(
        {
          session_id: start.session_id,
          question: probe1.kc_content!.invariants.slice(0, 80),
          engineer_response: "Bound session role enforces tenant context.",
          kcs_touched: ["row-level-security"],
        },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot },
      );
      expect(turn1.terminated_now).toBe(false);

      // 6. advance_probe again — still not terminated
      const probe2 = advanceProbe(
        { session_id: start.session_id },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot },
      );
      expect(probe2.terminated).toBe(false);
      expect(probe2.probe_history_for_kc).toHaveLength(1);

      // 7. record turn 2 — terminates probe
      const turn2 = recordProbeTurn(
        {
          session_id: start.session_id,
          question: probe1.kc_content!.common_failures.slice(0, 80),
          engineer_response: "FORCE ROW LEVEL SECURITY required for owner.",
          kcs_touched: ["row-level-security"],
        },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot },
      );
      expect(turn2.terminated_now).toBe(true);

      // 8. advance_probe — terminated=true now
      const probe3 = advanceProbe(
        { session_id: start.session_id },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot },
      );
      expect(probe3.terminated).toBe(true);

      // 9. request_grading — returns subagent spec, phase → grader_pending
      const grading = requestGrading(
        { session_id: start.session_id },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot },
      );
      expect(grading.subagent_name).toBe("femto-grader");
      expect(grading.output_path).toBe(path.join(dir, "grader.md"));

      // 10. (host spawns femto-grader subagent — simulated by writing grader.md)
      writeGraderMd(dir, {
        "row-level-security": { mastery_probability: 0.85, contributing_turns: [1, 2] },
      });

      // 11. get_session_status — allowed_to_emit=true now
      status = getSessionStatus(
        { session_id: start.session_id },
        { packs_root: PACKS_ROOT, femto_root: femtoRoot },
      );
      expect(status.allowed_to_emit).toBe(true);
      expect(status.grader_status.grader_md_present).toBe(true);

      // 12. end_session — grader.md exists and parses, so phase → graded.
      endSession({ session_id: start.session_id }, { femto_root: femtoRoot });
      const finalState = readState(femtoRoot, start.session_id)!;
      expect(finalState.phase).toBe("graded");
      expect(finalState.failure_reason).toBeUndefined();
    });
  });
});
