import * as path from "node:path";
import { z } from "zod";
import { Slug, type PackConfigT } from "@femto/pack-schema";
import {
  CoverageEntry,
  Turn,
  type CoverageEntryT,
  type TurnT,
} from "../state.js";
import { readState, writeStateAtomic, sessionDir } from "../state-io.js";
import { resolveFemtoRoot } from "../session.js";
import { loadPack, normalizePackRoots } from "../packs.js";
import { loadKCContent, type KCContent } from "../kc-content.js";
import { validateReadOutput } from "../reads-validation.js";
import { SessionNotFoundError } from "./get-session-status.js";
import { verifyStateBinding } from "../cc-session-binding.js";

export const AdvanceProbeInput = z.object({
  session_id: z.string().uuid(),
});

const KCContentSchema = z.object({
  concept: z.string(),
  invariants: z.string(),
  mechanisms: z.string(),
  common_failures: z.string(),
  diagnostic_heuristics: z.string(),
});

export const AdvanceProbeOutput = z.object({
  terminated: z.boolean(),
  current_kc: Slug.nullable(),
  kc_content: KCContentSchema.nullable(),
  probe_history_for_kc: z.array(Turn),
  coverage: z.record(Slug, CoverageEntry),
});

export type AdvanceProbeInputT = z.infer<typeof AdvanceProbeInput>;
export type AdvanceProbeOutputT = z.infer<typeof AdvanceProbeOutput>;

export interface AdvanceProbeContext {
  pack_roots?: string[];
  packs_root?: string;
  femto_root?: string;
  femto_plugin_data?: string;
  cwd?: string;
}

export class ReadValidationFailedError extends Error {
  readonly code = -32003;
  readonly missing: string[];
  readonly malformed: string[];
  constructor(missing: string[], malformed: string[]) {
    super(
      `required reads not yet validated. missing: [${missing.join(", ")}]; malformed: [${malformed.join(", ")}]`,
    );
    this.name = "ReadValidationFailedError";
    this.missing = missing;
    this.malformed = malformed;
  }
}

function minRequiredFor(pack: PackConfigT, kcId: string): number {
  return (
    pack.probe_config.per_kc_overrides[kcId] ??
    pack.probe_config.default_min_turns_per_kc
  );
}

function pickCurrentKc(
  pack: PackConfigT,
  coverage: Record<string, CoverageEntryT>,
): string | null {
  // Pick least-covered required KC by deficit (min_required - turns_so_far),
  // tie-break by pack-declared order (first-encountered wins on equal deficit).
  let bestKc: string | null = null;
  let bestDeficit = -Infinity;
  for (const kcId of pack.required_for_gating) {
    const entry = coverage[kcId];
    const deficit = entry.min_required - entry.turns_so_far;
    if (deficit <= 0) continue;
    if (deficit > bestDeficit) {
      bestDeficit = deficit;
      bestKc = kcId;
    }
  }
  return bestKc;
}

export function advanceProbe(
  input: AdvanceProbeInputT,
  ctx: AdvanceProbeContext,
): AdvanceProbeOutputT {
  const femtoRoot = ctx.femto_root ?? resolveFemtoRoot();
  const packsRoots = normalizePackRoots(ctx);

  const state = readState(femtoRoot, input.session_id);
  if (!state) throw new SessionNotFoundError(input.session_id);
  verifyStateBinding(state, ctx);

  const loaded = loadPack(packsRoots, state.pack_id);
  const pack = loaded.pack;

  // Validate required reads from filesystem (filesystem is canonical truth).
  const dir = sessionDir(femtoRoot, state.session_id);
  const missing: string[] = [];
  const malformed: string[] = [];
  for (const decl of pack.reads) {
    if (!decl.required) continue;
    const outputPath = path.join(dir, "reads", `${decl.id}.md`);
    const outcome = validateReadOutput(outputPath, decl.output_schema);
    if (outcome.state === "missing") missing.push(decl.id);
    else if (outcome.state === "malformed") malformed.push(decl.id);
  }
  if (missing.length > 0 || malformed.length > 0) {
    throw new ReadValidationFailedError(missing, malformed);
  }

  // Phase transition: reads_pending → probe_active on first successful advance.
  if (state.phase === "reads_pending") {
    state.phase = "probe_active";
    writeStateAtomic(femtoRoot, state);
  }

  // Compute coverage map.
  const coverage: Record<string, CoverageEntryT> = {};
  for (const kcId of pack.required_for_gating) {
    coverage[kcId] = {
      turns_so_far: state.coverage[kcId]?.turns_so_far ?? 0,
      min_required: minRequiredFor(pack, kcId),
    };
  }

  const terminated = pack.required_for_gating.every(
    (kc) => coverage[kc].turns_so_far >= coverage[kc].min_required,
  );

  if (terminated) {
    return {
      terminated: true,
      current_kc: null,
      kc_content: null,
      probe_history_for_kc: [],
      coverage,
    };
  }

  const currentKc = pickCurrentKc(pack, coverage);
  if (currentKc === null) {
    // terminated=false implies a deficit exists; defensive fallback.
    return {
      terminated: true,
      current_kc: null,
      kc_content: null,
      probe_history_for_kc: [],
      coverage,
    };
  }

  const kcContent: KCContent = loadKCContent(loaded.pack_dir, currentKc);
  const probeHistoryForKc: TurnT[] = state.probe_log.filter((t) =>
    t.kcs_touched.includes(currentKc),
  );

  return {
    terminated: false,
    current_kc: currentKc,
    kc_content: kcContent,
    probe_history_for_kc: probeHistoryForKc,
    coverage,
  };
}
