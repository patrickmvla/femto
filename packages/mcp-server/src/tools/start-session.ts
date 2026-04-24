import * as path from "node:path";
import { z } from "zod";
import { Slug } from "@femto/pack-schema";
import { createSession, resolveFemtoRoot } from "../session.js";
import { sessionDir, readState, writeStateAtomic } from "../state-io.js";
import { loadPack, normalizePackRoots } from "../packs.js";
import { pinCcSessionId } from "../cc-session-binding.js";
import { ReadSpec, readSpecFromDecl, type ReadSpecT } from "./types.js";

export const StartSessionInput = z.object({
  pack_id: Slug,
  problem_context: z.string().min(1),
});

export const StartSessionOutput = z.object({
  session_id: z.string().uuid(),
  required_reads: z.array(ReadSpec),
  optional_reads: z.array(ReadSpec),
});

export type StartSessionInputT = z.infer<typeof StartSessionInput>;
export type StartSessionOutputT = z.infer<typeof StartSessionOutput>;

export interface StartSessionContext {
  /** Ordered pack roots (shipped first, org-local later). New preferred field. */
  pack_roots?: string[];
  /** @deprecated Legacy single-root field; normalized into pack_roots internally. */
  packs_root?: string;
  femto_root?: string;
  plugin_version: string;
  femto_plugin_data?: string;
  cwd?: string;
}

export function startSession(
  input: StartSessionInputT,
  ctx: StartSessionContext,
): StartSessionOutputT {
  const packsRoots = normalizePackRoots(ctx);
  const femtoRoot = ctx.femto_root ?? resolveFemtoRoot();

  const loaded = loadPack(packsRoots, input.pack_id);
  const pack = loaded.pack;

  const state = createSession({
    pack_id: pack.id,
    pack_version: pack.version,
    plugin_version: ctx.plugin_version,
    femto_root: femtoRoot,
  });

  if (ctx.femto_plugin_data) {
    const cwd = ctx.cwd ?? process.cwd();
    const pin = pinCcSessionId(ctx.femto_plugin_data, cwd, state.session_id);
    const persisted = readState(femtoRoot, state.session_id);
    if (persisted) {
      if (pin.cc_session_id) persisted.cc_session_id = pin.cc_session_id;
      if (pin.warning) persisted.binding_warning = pin.warning;
      writeStateAtomic(femtoRoot, persisted);
      state.cc_session_id = pin.cc_session_id;
      state.binding_warning = pin.warning;
    }
  }

  const readsDir = path.join(sessionDir(femtoRoot, state.session_id), "reads");

  const splitReads = (required: boolean): ReadSpecT[] =>
    pack.reads
      .filter((r) => r.required === required)
      .map((r) =>
        readSpecFromDecl(r, path.join(readsDir, `${r.id}.md`)),
      );

  return {
    session_id: state.session_id,
    required_reads: splitReads(true),
    optional_reads: splitReads(false),
  };
}
