import { z } from "zod";
import { Slug } from "@femto/pack-schema";

export const ReadState = z.enum([
  "not_invoked",
  "invoked_pending",
  "ok",
  "malformed",
  "missing",
]);

export const ReadStatus = z.object({
  state: ReadState,
  validation_errors: z.array(z.string()).optional(),
  retry_count: z.number().int().min(0).default(0),
});

export const CoverageEntry = z.object({
  turns_so_far: z.number().int().min(0),
  min_required: z.number().int().min(1),
});

export const Turn = z.object({
  turn_index: z.number().int().min(1),
  question: z.string(),
  engineer_response: z.string(),
  kcs_touched: z.array(Slug).min(1),
  recorded_at: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/),
});

export const SessionPhase = z.enum([
  "reads_pending",
  "probe_active",
  "grader_pending",
  "graded",
  "failed",
]);

const IsoUtc = z
  .string()
  .regex(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/,
    "must be ISO 8601 UTC (e.g., 2026-04-23T10:00:00Z)",
  );

export const SessionState = z.object({
  session_id: z.string().uuid(),
  pack_id: Slug,
  pack_version: z.string(),
  plugin_version: z.string(),
  created_at: IsoUtc,
  probe_last_turn_at: IsoUtc.optional(),
  phase: SessionPhase,
  failure_reason: z.string().optional(),
  reads_status: z.record(Slug, ReadStatus).default({}),
  coverage: z.record(Slug, CoverageEntry).default({}),
  probe_log: z.array(Turn).default([]),
  grader_subagent_dispatched: z.boolean().default(false),
  cc_session_id: z.string().optional(),
  binding_warning: z.string().optional(),
});

export type ReadStateT = z.infer<typeof ReadState>;
export type ReadStatusT = z.infer<typeof ReadStatus>;
export type CoverageEntryT = z.infer<typeof CoverageEntry>;
export type SessionPhaseT = z.infer<typeof SessionPhase>;
export type TurnT = z.infer<typeof Turn>;
export type SessionStateT = z.infer<typeof SessionState>;
