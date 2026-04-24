import * as path from "node:path";
import { z } from "zod";
import type { PackConfigT } from "@femto/pack-schema";
import { readState, writeStateAtomic, sessionDir } from "../state-io.js";
import { resolveFemtoRoot } from "../session.js";
import { loadPack, normalizePackRoots } from "../packs.js";
import { SessionNotFoundError } from "./get-session-status.js";
import { verifyStateBinding } from "../cc-session-binding.js";

export const RequestGradingInput = z.object({
  session_id: z.string().uuid(),
});

export const RequestGradingOutput = z.object({
  subagent_name: z.literal("femto-grader"),
  task_description: z.string(),
  inputs_path: z.string(),
  output_path: z.string(),
});

export type RequestGradingInputT = z.infer<typeof RequestGradingInput>;
export type RequestGradingOutputT = z.infer<typeof RequestGradingOutput>;

export interface RequestGradingContext {
  pack_roots?: string[];
  packs_root?: string;
  femto_root?: string;
  femto_plugin_data?: string;
  cwd?: string;
}

export class PhaseMismatchError extends Error {
  readonly code = -32002;
  constructor(message: string) {
    super(message);
    this.name = "PhaseMismatchError";
  }
}

function minRequiredFor(pack: PackConfigT, kcId: string): number {
  return (
    pack.probe_config.per_kc_overrides[kcId] ??
    pack.probe_config.default_min_turns_per_kc
  );
}

function probeTerminated(
  pack: PackConfigT,
  state: { coverage: Record<string, { turns_so_far: number }> },
): boolean {
  return pack.required_for_gating.every((kc) => {
    const turnsSoFar = state.coverage[kc]?.turns_so_far ?? 0;
    return turnsSoFar >= minRequiredFor(pack, kc);
  });
}

export function requestGrading(
  input: RequestGradingInputT,
  ctx: RequestGradingContext,
): RequestGradingOutputT {
  const femtoRoot = ctx.femto_root ?? resolveFemtoRoot();
  const packsRoots = normalizePackRoots(ctx);

  const state = readState(femtoRoot, input.session_id);
  if (!state) throw new SessionNotFoundError(input.session_id);
  verifyStateBinding(state, ctx);

  const pack = loadPack(packsRoots, state.pack_id).pack;

  if (!probeTerminated(pack, state)) {
    throw new PhaseMismatchError(
      `cannot request grading: probe not terminated. Required KCs not yet at minimum turns.`,
    );
  }

  const dir = sessionDir(femtoRoot, state.session_id);
  const outputPath = path.join(dir, "grader.md");

  state.phase = "grader_pending";
  state.grader_subagent_dispatched = true;
  writeStateAtomic(femtoRoot, state);

  const taskDescription =
    `Grade femto session ${state.session_id} for pack ${state.pack_id} (v${state.pack_version}). ` +
    `Read probe-log.md and reads/*.md from ${dir}; load pack KC content from packs root; ` +
    `evaluate per-turn correctness and per-KC mastery; write grader.md to ${outputPath} ` +
    `using the femto grader format (YAML frontmatter + markdown body).`;

  return {
    subagent_name: "femto-grader",
    task_description: taskDescription,
    inputs_path: dir,
    output_path: outputPath,
  };
}
