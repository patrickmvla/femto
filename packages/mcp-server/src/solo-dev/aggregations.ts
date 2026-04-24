import * as fs from "node:fs";
import * as path from "node:path";
import { listSessionDirs, readState, sessionDir } from "../state-io.js";
import type { SessionStateT } from "../state.js";
import { eventsPath } from "../events.js";
import { readGraderMd, type GraderFrontmatterT } from "../grader-md.js";

export interface SessionListItem {
  session_id: string;
  pack_id: string;
  pack_version: string;
  started_at: string;
  phase: string;
  failure_reason?: string;
  allowed_to_emit: boolean;
}

export interface MasteryTrendPoint {
  session_id: string;
  started_at: string;
  mastery_probability: number;
  threshold: number;
}

export interface MasteryTrend {
  pack_id: string;
  kc_id: string;
  points: MasteryTrendPoint[];
}

export interface CostSummary {
  reaper_window_days: number;
  total_input_tokens: number;
  total_output_tokens: number;
  by_model: Record<string, { input_tokens: number; output_tokens: number }>;
  sessions_counted: number;
  note: string;
}

interface ParsedEvent {
  event?: string;
  [key: string]: unknown;
}

export function readEventsTolerant(femtoRoot: string, sessionId: string): ParsedEvent[] {
  const p = eventsPath(femtoRoot, sessionId);
  let raw: string;
  try {
    raw = fs.readFileSync(p, "utf-8");
  } catch {
    return [];
  }
  const lines = raw.split("\n");
  const out: ParsedEvent[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      // tolerant: skip malformed lines (typically a partial-trailing line during write)
    }
  }
  return out;
}

function loadAllStates(femtoRoot: string): { state: SessionStateT; sessionId: string }[] {
  const out: { state: SessionStateT; sessionId: string }[] = [];
  for (const sessionId of listSessionDirs(femtoRoot)) {
    try {
      const state = readState(femtoRoot, sessionId);
      if (state) out.push({ state, sessionId });
    } catch {
      // skip unparseable state.json
    }
  }
  return out;
}

function loadGraderMastery(
  femtoRoot: string,
  sessionId: string,
): GraderFrontmatterT["per_kc_mastery"] | null {
  const p = path.join(sessionDir(femtoRoot, sessionId), "grader.md");
  const out = readGraderMd(p);
  if (out.state !== "ok") return null;
  return out.data.per_kc_mastery;
}

function isSessionAllowedToEmit(
  perKc: GraderFrontmatterT["per_kc_mastery"] | null,
  requiredKcs: string[],
  threshold: number,
): boolean {
  if (!perKc) return false;
  return requiredKcs.every((kc) => {
    const m = perKc[kc]?.mastery_probability;
    return typeof m === "number" && m >= threshold;
  });
}

export interface SessionsContext {
  femto_root: string;
  threshold_lookup?: (packId: string, packVersion: string) => number | undefined;
  required_kcs_lookup?: (packId: string, packVersion: string) => string[] | undefined;
}

export function listSessionSummaries(ctx: SessionsContext): SessionListItem[] {
  const all = loadAllStates(ctx.femto_root);
  const out: SessionListItem[] = [];
  for (const { state, sessionId } of all) {
    const perKc = loadGraderMastery(ctx.femto_root, sessionId);
    const threshold =
      ctx.threshold_lookup?.(state.pack_id, state.pack_version) ?? 0.6;
    const requiredKcs =
      ctx.required_kcs_lookup?.(state.pack_id, state.pack_version) ?? [];
    out.push({
      session_id: sessionId,
      pack_id: state.pack_id,
      pack_version: state.pack_version,
      started_at: state.created_at,
      phase: state.phase,
      failure_reason: state.failure_reason,
      allowed_to_emit: isSessionAllowedToEmit(perKc, requiredKcs, threshold),
    });
  }
  out.sort((a, b) => b.started_at.localeCompare(a.started_at));
  return out;
}

export function getCurrentSessionSummary(
  ctx: SessionsContext,
): SessionListItem | null {
  const sessions = listSessionSummaries(ctx);
  return sessions[0] ?? null;
}

export function getSessionDetail(
  femtoRoot: string,
  sessionId: string,
): {
  state: SessionStateT;
  events: ParsedEvent[];
  files: { probe_log_present: boolean; grader_md_present: boolean; reads: string[] };
} | null {
  const state = readState(femtoRoot, sessionId);
  if (!state) return null;
  const events = readEventsTolerant(femtoRoot, sessionId);
  const dir = sessionDir(femtoRoot, sessionId);
  const probeLogPresent = fs.existsSync(path.join(dir, "probe-log.md"));
  const graderMdPresent = fs.existsSync(path.join(dir, "grader.md"));
  let reads: string[] = [];
  try {
    reads = fs
      .readdirSync(path.join(dir, "reads"), { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith(".md"))
      .map((e) => e.name.replace(/\.md$/, ""));
  } catch {
    // no reads dir
  }
  return {
    state,
    events,
    files: { probe_log_present: probeLogPresent, grader_md_present: graderMdPresent, reads },
  };
}

export interface MasteryTrendContext extends SessionsContext {}

export function computeMasteryTrend(
  ctx: MasteryTrendContext,
  packId: string,
  kcId: string,
): MasteryTrend {
  const all = loadAllStates(ctx.femto_root);
  const matching = all.filter(({ state }) => state.pack_id === packId);
  const points: MasteryTrendPoint[] = [];
  for (const { state, sessionId } of matching) {
    const perKc = loadGraderMastery(ctx.femto_root, sessionId);
    const m = perKc?.[kcId]?.mastery_probability;
    if (typeof m !== "number") continue;
    const threshold =
      ctx.threshold_lookup?.(state.pack_id, state.pack_version) ?? 0.6;
    points.push({
      session_id: sessionId,
      started_at: state.created_at,
      mastery_probability: m,
      threshold,
    });
  }
  points.sort((a, b) => a.started_at.localeCompare(b.started_at));
  return { pack_id: packId, kc_id: kcId, points };
}

export function computeCostSummary(
  femtoRoot: string,
  reaperWindowDays: number,
): CostSummary {
  const all = loadAllStates(femtoRoot);
  let totalIn = 0;
  let totalOut = 0;
  const byModel: Record<string, { input_tokens: number; output_tokens: number }> = {};
  let counted = 0;
  for (const { sessionId } of all) {
    const events = readEventsTolerant(femtoRoot, sessionId);
    const cost = events.findLast((e) => e.event === "estimate.session_cost");
    if (!cost) continue;
    counted += 1;
    const estimates = cost.estimates as
      | Array<Record<string, unknown>>
      | undefined;
    if (!estimates) continue;
    for (const est of estimates) {
      const model = String(est["gen_ai.request.model"] ?? "unknown");
      const inT = Number(est["gen_ai.usage.input_tokens"] ?? 0);
      const outT = Number(est["gen_ai.usage.output_tokens"] ?? 0);
      totalIn += inT;
      totalOut += outT;
      const bm = (byModel[model] ??= { input_tokens: 0, output_tokens: 0 });
      bm.input_tokens += inT;
      bm.output_tokens += outT;
    }
  }
  return {
    reaper_window_days: reaperWindowDays,
    total_input_tokens: totalIn,
    total_output_tokens: totalOut,
    by_model: byModel,
    sessions_counted: counted,
    note: "estimates derived from output sizes; actual billing on Claude Code subscription",
  };
}
