import { z } from "zod";
import { Slug, type PackConfigT } from "@femto/pack-schema";
import { CoverageEntry, type CoverageEntryT, type TurnT } from "../state.js";
import { readState, writeStateAtomic } from "../state-io.js";
import { resolveFemtoRoot, isoUtcNow } from "../session.js";
import { loadPack, normalizePackRoots } from "../packs.js";
import { writeProbeLog } from "../probe-log.js";
import { SessionNotFoundError } from "./get-session-status.js";
import { verifyStateBinding } from "../cc-session-binding.js";

export const RecordProbeTurnInput = z.object({
  session_id: z.string().uuid(),
  question: z.string().min(1),
  engineer_response: z.string().min(1),
  kcs_touched: z.array(Slug).min(1),
});

export const RecordProbeTurnOutput = z.object({
  ack: z.literal(true),
  coverage_updated: z.record(Slug, CoverageEntry),
  terminated_now: z.boolean(),
});

export type RecordProbeTurnInputT = z.infer<typeof RecordProbeTurnInput>;
export type RecordProbeTurnOutputT = z.infer<typeof RecordProbeTurnOutput>;

export interface RecordProbeTurnContext {
  pack_roots?: string[];
  packs_root?: string;
  femto_root?: string;
  femto_plugin_data?: string;
  cwd?: string;
}

export class InvalidKcTouchedError extends Error {
  readonly code = -32602;
  readonly invalid: string[];
  constructor(invalid: string[]) {
    super(
      `kcs_touched contains KC IDs not declared in pack: [${invalid.join(", ")}]`,
    );
    this.name = "InvalidKcTouchedError";
    this.invalid = invalid;
  }
}

function minRequiredFor(pack: PackConfigT, kcId: string): number {
  return (
    pack.probe_config.per_kc_overrides[kcId] ??
    pack.probe_config.default_min_turns_per_kc
  );
}

function assembleCoverage(
  pack: PackConfigT,
  state: { coverage: Record<string, { turns_so_far: number; min_required: number }> },
): Record<string, CoverageEntryT> {
  const out: Record<string, CoverageEntryT> = {};
  for (const kcId of pack.required_for_gating) {
    out[kcId] = {
      turns_so_far: state.coverage[kcId]?.turns_so_far ?? 0,
      min_required: minRequiredFor(pack, kcId),
    };
  }
  return out;
}

function allMet(coverage: Record<string, CoverageEntryT>): boolean {
  return Object.values(coverage).every(
    (c) => c.turns_so_far >= c.min_required,
  );
}

export function recordProbeTurn(
  input: RecordProbeTurnInputT,
  ctx: RecordProbeTurnContext,
): RecordProbeTurnOutputT {
  const femtoRoot = ctx.femto_root ?? resolveFemtoRoot();
  const packsRoots = normalizePackRoots(ctx);

  const state = readState(femtoRoot, input.session_id);
  if (!state) throw new SessionNotFoundError(input.session_id);
  verifyStateBinding(state, ctx);

  const pack = loadPack(packsRoots, state.pack_id).pack;

  // Validate kcs_touched against pack.kcs.
  const knownKcs = new Set(pack.kcs);
  const invalid = input.kcs_touched.filter((kc) => !knownKcs.has(kc));
  if (invalid.length > 0) throw new InvalidKcTouchedError(invalid);

  const coverageBefore = assembleCoverage(pack, state);
  const wasAllMet = allMet(coverageBefore);

  // Append turn.
  const turnIndex = state.probe_log.length + 1;
  const now = isoUtcNow();
  const turn: TurnT = {
    turn_index: turnIndex,
    question: input.question,
    engineer_response: input.engineer_response,
    kcs_touched: input.kcs_touched,
    recorded_at: now,
  };
  state.probe_log.push(turn);

  // Update coverage for required KCs touched by this turn.
  const requiredSet = new Set(pack.required_for_gating);
  for (const kc of input.kcs_touched) {
    if (!requiredSet.has(kc)) continue;
    const prior = state.coverage[kc]?.turns_so_far ?? 0;
    state.coverage[kc] = {
      turns_so_far: prior + 1,
      min_required: minRequiredFor(pack, kc),
    };
  }

  state.probe_last_turn_at = now;

  writeStateAtomic(femtoRoot, state);
  writeProbeLog(femtoRoot, state.session_id, state.probe_log);

  const coverageAfter = assembleCoverage(pack, state);
  const isAllMet = allMet(coverageAfter);
  const terminatedNow = !wasAllMet && isAllMet;

  return {
    ack: true,
    coverage_updated: coverageAfter,
    terminated_now: terminatedNow,
  };
}
