import * as fs from "node:fs";
import * as path from "node:path";
import { z } from "zod";
import { readState, writeStateAtomic, sessionDir } from "../state-io.js";
import { resolveFemtoRoot } from "../session.js";
import { readGraderMd } from "../grader-md.js";
import { SessionNotFoundError } from "./get-session-status.js";
import { verifyStateBinding } from "../cc-session-binding.js";

export const EndSessionInput = z.object({
  session_id: z.string().uuid(),
});

export const EndSessionOutput = z.object({
  ack: z.literal(true),
});

export type EndSessionInputT = z.infer<typeof EndSessionInput>;
export type EndSessionOutputT = z.infer<typeof EndSessionOutput>;

export interface EndSessionContext {
  femto_root?: string;
  femto_plugin_data?: string;
  cwd?: string;
}

const TERMINAL_PHASES = new Set(["graded", "failed"]);

export function endSession(
  input: EndSessionInputT,
  ctx: EndSessionContext,
): EndSessionOutputT {
  const femtoRoot = ctx.femto_root ?? resolveFemtoRoot();
  const state = readState(femtoRoot, input.session_id);
  if (!state) throw new SessionNotFoundError(input.session_id);
  verifyStateBinding(state, ctx);

  if (TERMINAL_PHASES.has(state.phase)) {
    return { ack: true };
  }

  const dir = sessionDir(femtoRoot, state.session_id);
  const graderMdPath = path.join(dir, "grader.md");

  if (fs.existsSync(graderMdPath)) {
    const parsed = readGraderMd(graderMdPath);
    if (parsed.state === "ok") {
      state.phase = "graded";
    } else {
      state.phase = "failed";
      state.failure_reason =
        state.failure_reason ?? `grader_md_${parsed.state}`;
    }
  } else {
    state.phase = "failed";
    state.failure_reason = state.failure_reason ?? "ended_before_grading";
  }

  writeStateAtomic(femtoRoot, state);
  return { ack: true };
}
