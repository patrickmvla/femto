import * as fs from "node:fs";
import * as path from "node:path";
import { z } from "zod";
import type { PackConfigT } from "@femto/pack-schema";
import { ReadStatus, type ReadStatusT, SessionPhase, CoverageEntry } from "../state.js";
import { readState, sessionDir } from "../state-io.js";
import { resolveFemtoRoot } from "../session.js";
import { loadPack, normalizePackRoots } from "../packs.js";
import { validateReadOutput } from "../reads-validation.js";
import { readGraderMd } from "../grader-md.js";
import { verifyStateBinding } from "../cc-session-binding.js";

export const GetSessionStatusInput = z.object({
  session_id: z.string().uuid(),
});

const ProbeStatus = z.object({
  coverage: z.record(z.string(), CoverageEntry),
  terminated: z.boolean(),
});

const GraderStatus = z.object({
  subagent_dispatched: z.boolean(),
  grader_md_present: z.boolean(),
});

export const GetSessionStatusOutput = z.object({
  phase: SessionPhase,
  failure_reason: z.string().optional(),
  reads_status: z.record(z.string(), ReadStatus),
  probe_status: ProbeStatus,
  grader_status: GraderStatus,
  allowed_to_emit: z.boolean(),
  errors: z.array(z.string()),
  events_path: z.string().optional(),
});

export type GetSessionStatusInputT = z.infer<typeof GetSessionStatusInput>;
export type GetSessionStatusOutputT = z.infer<typeof GetSessionStatusOutput>;

export interface GetSessionStatusContext {
  pack_roots?: string[];
  packs_root?: string;
  femto_root?: string;
  femto_plugin_data?: string;
  cwd?: string;
}

export class SessionNotFoundError extends Error {
  readonly code = -32001;
  constructor(sessionId: string) {
    super(`session not found: ${sessionId}`);
    this.name = "SessionNotFoundError";
  }
}

function minRequiredFor(pack: PackConfigT, kcId: string): number {
  return (
    pack.probe_config.per_kc_overrides[kcId] ??
    pack.probe_config.default_min_turns_per_kc
  );
}

export function getSessionStatus(
  input: GetSessionStatusInputT,
  ctx: GetSessionStatusContext,
): GetSessionStatusOutputT {
  const femtoRoot = ctx.femto_root ?? resolveFemtoRoot();
  const packsRoots = normalizePackRoots(ctx);

  const state = readState(femtoRoot, input.session_id);
  if (!state) throw new SessionNotFoundError(input.session_id);
  verifyStateBinding(state, ctx);

  const pack = loadPack(packsRoots, state.pack_id).pack;

  const dir = sessionDir(femtoRoot, state.session_id);
  const errors: string[] = [];

  // Reads validation
  const readsStatus: Record<string, ReadStatusT> = {};
  for (const decl of pack.reads) {
    const outputPath = path.join(dir, "reads", `${decl.id}.md`);
    const prior = state.reads_status[decl.id];
    const retryCount = prior?.retry_count ?? 0;
    const outcome = validateReadOutput(outputPath, decl.output_schema);
    if (outcome.state === "missing") {
      readsStatus[decl.id] = decl.required
        ? { state: "missing", retry_count: retryCount }
        : { state: "missing", retry_count: retryCount };
    } else if (outcome.state === "malformed") {
      readsStatus[decl.id] = {
        state: "malformed",
        validation_errors: outcome.errors,
        retry_count: retryCount,
      };
      if (decl.required) {
        errors.push(
          `required read "${decl.id}" malformed: ${outcome.errors.join("; ")}`,
        );
      }
    } else {
      readsStatus[decl.id] = { state: "ok", retry_count: retryCount };
    }
  }

  // Probe coverage — assemble per required_for_gating KC
  const coverage: Record<string, z.infer<typeof CoverageEntry>> = {};
  for (const kcId of pack.required_for_gating) {
    const turnsSoFar = state.coverage[kcId]?.turns_so_far ?? 0;
    const minRequired = minRequiredFor(pack, kcId);
    coverage[kcId] = { turns_so_far: turnsSoFar, min_required: minRequired };
  }
  const terminated = pack.required_for_gating.every(
    (kc) => coverage[kc].turns_so_far >= coverage[kc].min_required,
  );

  // Grader status + gate computation
  const graderMdPath = path.join(dir, "grader.md");
  const graderMdExists = fs.existsSync(graderMdPath);
  const graderRead = graderMdExists ? readGraderMd(graderMdPath) : { state: "missing" as const };

  let allowedToEmit = false;
  if (graderRead.state === "ok") {
    allowedToEmit = pack.required_for_gating.every((kc) => {
      const m = graderRead.data.per_kc_mastery[kc]?.mastery_probability;
      return m !== undefined && m >= pack.threshold;
    });
  } else if (graderRead.state === "malformed") {
    errors.push(`grader.md malformed: ${graderRead.error}`);
  }

  const eventsPath = path.join(dir, "events.jsonl");
  return {
    phase: state.phase,
    failure_reason: state.failure_reason,
    reads_status: readsStatus,
    probe_status: { coverage, terminated },
    grader_status: {
      subagent_dispatched: state.grader_subagent_dispatched,
      grader_md_present: graderMdExists,
    },
    allowed_to_emit: allowedToEmit,
    errors,
    events_path: fs.existsSync(eventsPath) ? eventsPath : undefined,
  };
}
